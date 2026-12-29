// 파일 하나를 서버의 임시 파일로 올린다. 조각 여럿을 한꺼번에 보낸다. 임시 파일에 이름을 주거나 지우는 것은 부르는 쪽
import { openSource, SourceError, type SourceFile } from '../../../localFiles/source'
import { attrsOf, FileError, whole } from '../../files/list'
import { SFTP_STATUS, SftpError, type Session } from '../../files/session'
import { watermark } from '../download/file'
import type { Share } from '../slots'
import type { LocalNode } from './scan'

export type UploadFailure =
  | 'permission'
  | 'folder-gone'
  | 'disconnected'
  | 'cancelled'
  | 'shrunk'
  | 'exposed'
  | 'exists'
  | 'not-file'
  | 'unsafe'
  | 'disk-full'
  | 'not-writable'
  /** 관리자: 남이 바꿀 수 있는 폴더, 덮어쓰지 않는 파일 */
  | 'admin-folder'
  | 'protected'
  | 'changed'
  | 'folder'
  | 'busy'
  | 'no-shell'
  | 'server-changed'
  | 'failed'

export class UploadError extends Error {
  readonly kind: UploadFailure
  /** 'admin-folder': 합치려던 폴더의 이름. 올릴 폴더 자체면 없다 */
  readonly folder?: string
  /** 까닭의 말에 어디인지를 적을 때 */
  readonly said?: string
  /** 그 말의 폴더의 전체 경로. 줄의 말풍선에 적는다 */
  readonly place?: string
  constructor(kind: UploadFailure, folder?: string, { said, place }: { said?: string; place?: string } = {}) {
    super(kind)
    this.kind = kind
    this.folder = folder
    this.said = said
    this.place = place
  }
}

export const uploadError = (session: Session, error: unknown): Error => {
  if (error instanceof UploadError || error instanceof SourceError || error instanceof FileError) return error
  if (session.dead) return new UploadError('disconnected')
  if (error instanceof SftpError) {
    if (error.status === SFTP_STATUS.permissionDenied) return new UploadError('permission')
    if (error.status === SFTP_STATUS.noSuchFile) return new UploadError('folder-gone')
  }
  return new UploadError('failed')
}

/** SFTP의 속성에서 종류와, 견줄 크기와 때 */
export const stampOf = (raw: unknown): { type: number; size: number; modifiedAt: number } => {
  const attrs = attrsOf(raw)
  return { type: whole(attrs['mode'], 0xffff) & 0o170000, size: whole(attrs['size'], Number.MAX_SAFE_INTEGER), modifiedAt: whole(attrs['mtime'], 0xffffffff) * 1000 }
}

export interface Upload {
  session: Session
  source: LocalNode
  /** 새로 만들 임시 파일 */
  temp: string
  /** 만들 때의 권한. 서버의 umask가 깎는다 */
  mode: number
  /** 덮어쓰기의 임시 파일: 남이 읽을 수 없어야 한다 */
  private: boolean
  signal: AbortSignal
  chunk: number
  slots: Share
  workers: number
  /**
   * 이어 올린다: 확인한 임시 파일의 손잡이와, 확인에 쓴 올릴 파일(다시 열지 않는다). 둘 다 여기서 닫는다.
   * mode는 다 올리고 되돌릴 권한
   */
  resume?: { handle: Buffer; local: SourceFile; from: number; mode?: number }
  /** 새 파일이 이만큼 크면 올리는 동안 나만 읽게 둔다(이어 붙이려면 남이 못 써야 한다) */
  guardFrom?: number
  /** 임시 파일을 새로 만들었다 */
  created?: (made: Made) => void
  /** bytes: 옮긴 양. mark: 앞에서부터 빈틈없이 옮긴 곳(답이 온 쓰기만) */
  progress: (bytes: number, mark: number) => void
}

export interface Made {
  size: number
  modifiedAt: number
  uid?: number
  /** 다 올리고 되돌릴 권한 */
  mode?: number
  /** 이어 붙일 수 있는 파일. 0600으로 바꾸지 못하는 디스크면 아니다 */
  resumable: boolean
}

/** 올린 크기를 돌려준다 */
export async function uploadFile(job: Upload): Promise<number> {
  const { session, signal, temp } = job
  let handle: Buffer | undefined = job.resume?.handle
  if (signal.aborted) {
    if (handle) void session.closeHandle(handle).catch(() => {})
    void job.resume?.local.close()
    throw new UploadError('cancelled')
  }
  const local = job.resume?.local ?? (await openSource(job.source.path, { follow: job.source.follow, within: job.source.within }))
  let over = false
  let abort = (): void => {}
  try {
    const { resume } = job
    // 크기는 연 때의 것만큼만. 커지는 로그도 끝난다
    const { size, modifiedAt } = local
    if (!handle) {
      const made = await session.createWith(temp, job.mode)
      if (!Buffer.isBuffer(made)) throw new UploadError('failed')
      handle = made
    }
    const opened = handle
    const attrs = async (): Promise<Record<string, unknown>> => attrsOf(await session.fstat(opened))
    const modeOf = async (): Promise<number> => whole((await attrs())['mode'], 0xffff) & 0o777
    let restore = resume?.mode
    // 다 올려 권한을 되돌린 것에 더 올린다(그사이 커졌다). 올리는 동안은 다시 나만
    if (restore !== undefined && resume!.from < size) await session.fchmod(opened, 0o600).catch(() => {})
    if (!resume) {
      let resumable = true
      if (job.private) {
        if (((await modeOf()) & 0o077) !== 0) {
          await session.fchmod(opened, 0o600)
          if (((await modeOf()) & 0o077) !== 0) throw new UploadError('exposed')
        }
      } else if (job.guardFrom !== undefined && size >= job.guardFrom) {
        const made = await modeOf()
        if ((made & 0o077) !== 0) {
          await session.fchmod(opened, 0o600).catch(() => {})
          if (((await modeOf()) & 0o077) === 0) restore = made
          else resumable = false
        }
      }
      const uid = (await attrs())['uid']
      job.created?.({ size, modifiedAt, ...(typeof uid === 'number' && { uid }), ...(restore !== undefined && { mode: restore }), resumable })
    }

    const from = resume?.from ?? 0
    const written = watermark(from)
    let next = from
    let sent = from
    const lane = async (): Promise<void> => {
      const buffer = Buffer.allocUnsafe(job.chunk)
      while (next < size && !over) {
        const release = await job.slots.take()
        try {
          if (next >= size || over) return
          const start = next
          const length = Math.min(job.chunk, size - start)
          next = start + length
          for (let at = 0; at < length; ) {
            const got = await local.read(buffer.subarray(at), length - at, start + at)
            if (got === 0) throw new UploadError('shrunk')
            at += got
          }
          if (over) return
          await session.write(opened, buffer, 0, length, start)
          sent += length
          written.add(start, start + length)
          if (!over) job.progress(sent, written.at)
        } finally {
          release()
        }
      }
    }
    // 취소는 답을 기다리지 않는다. 보낸 것의 자리는 답이 오면 돌아간다
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new UploadError('cancelled'))
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    })
    await Promise.race([Promise.all(Array.from({ length: Math.min(job.workers, Math.ceil((size - from) / job.chunk)) }, lane)), cancelled])

    if (whole((await attrs())['size'], Number.MAX_SAFE_INTEGER) !== size) throw new UploadError('failed')
    // 수정한 때는 안 돼도 된다
    if (modifiedAt > 0) await session.ftimes(opened, Math.floor(Date.now() / 1000), Math.floor(modifiedAt / 1000)).catch(() => {})
    // 되돌리지 못해도 올리기는 된 것이다
    if (restore !== undefined) await session.fchmod(opened, restore).catch(() => {})
    handle = undefined
    // 닫을 때 알려주는 실패(디스크 할당량)가 있다
    await session.closeHandle(opened)
    if (signal.aborted) throw new UploadError('cancelled')
    return size
  } catch (error) {
    throw uploadError(session, error)
  } finally {
    over = true
    signal.removeEventListener('abort', abort)
    if (handle) void session.closeHandle(handle).catch(() => {})
    void local.close()
  }
}

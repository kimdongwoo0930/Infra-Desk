// 파일 하나를 서버의 임시 파일로 올린다. 조각 여럿을 한꺼번에 보낸다. 임시 파일에 이름을 주거나 지우는 것은 부르는 쪽
import { openSource, SourceError, type SourceFile } from '../../../localFiles/source'
import { attrsOf, FileError, whole } from '../../files/list'
import { SFTP_STATUS, SftpError, type Session } from '../../files/session'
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
  | 'changed'
  | 'folder'
  | 'busy'
  | 'no-shell'
  | 'server-changed'
  | 'failed'

export class UploadError extends Error {
  readonly kind: UploadFailure
  constructor(kind: UploadFailure) {
    super(kind)
    this.kind = kind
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
  progress: (bytes: number) => void
}

/** 올린 크기를 돌려준다 */
export async function uploadFile(job: Upload): Promise<number> {
  const { session, signal, temp } = job
  if (signal.aborted) throw new UploadError('cancelled')
  const local: SourceFile = await openSource(job.source.path, { follow: job.source.follow, within: job.source.within })
  let handle: Buffer | undefined
  let over = false
  let abort = (): void => {}
  try {
    const opened = await session.createWith(temp, job.mode)
    if (!Buffer.isBuffer(opened)) throw new UploadError('failed')
    handle = opened
    const attrs = async (): Promise<Record<string, unknown>> => attrsOf(await session.fstat(opened))
    if (job.private && (whole((await attrs())['mode'], 0xffff) & 0o077) !== 0) {
      await session.fchmod(opened, 0o600)
      if ((whole((await attrs())['mode'], 0xffff) & 0o077) !== 0) throw new UploadError('exposed')
    }

    // 크기는 연 때의 것만큼만. 커지는 로그도 끝난다
    const { size } = local
    let next = 0
    let sent = 0
    const lane = async (): Promise<void> => {
      const buffer = Buffer.allocUnsafe(job.chunk)
      while (next < size && !over) {
        const release = await job.slots.take()
        try {
          if (next >= size || over) return
          const from = next
          const length = Math.min(job.chunk, size - from)
          next = from + length
          for (let at = 0; at < length; ) {
            const got = await local.read(buffer.subarray(at), length - at, from + at)
            if (got === 0) throw new UploadError('shrunk')
            at += got
          }
          if (over) return
          await session.write(opened, buffer, 0, length, from)
          sent += length
          if (!over) job.progress(sent)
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
    await Promise.race([Promise.all(Array.from({ length: Math.min(job.workers, Math.ceil(size / job.chunk)) }, lane)), cancelled])

    if (whole((await attrs())['size'], Number.MAX_SAFE_INTEGER) !== size) throw new UploadError('failed')
    // 수정한 때는 안 돼도 된다
    if (local.modifiedAt > 0) await session.ftimes(opened, Math.floor(Date.now() / 1000), Math.floor(local.modifiedAt / 1000)).catch(() => {})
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

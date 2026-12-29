// 파일 하나를 임시 파일로 받는다. 조각 여럿을 한꺼번에 청해 온 순서대로 제자리에 쓴다.
// 다 받으면 임시 파일의 경로를 돌려주고, 실패하거나 취소하면 지운다
import type { FileHandle } from 'node:fs/promises'
import { localError } from '../../../localFiles/downloadFolder'
import { createPart, removePart } from '../../../localFiles/partFile'
import { attrsOf, FileError, whole } from '../../files/list'
import { SFTP_STATUS, SftpError, type Session } from '../../files/session'
import type { Share } from '../slots'
import { S_IFREG } from './scan'
import { AskError } from '../resume/signals'

export type DownloadFailure = 'permission' | 'not-found' | 'not-regular' | 'shrunk' | 'too-big' | 'too-much' | 'grown' | 'low-space' | 'cancelled' | 'disconnected' | 'failed'

export class DownloadError extends Error {
  readonly kind: DownloadFailure
  constructor(kind: DownloadFailure) {
    super(kind)
    this.kind = kind
  }
}

/** 앞에서부터 빈틈없이 받아 쓴 곳. 조각은 순서 없이 끝난다. 이어서 받기는 여기부터다 */
export function watermark(from = 0) {
  const ahead = new Map<number, number>()
  let mark = from
  return {
    add(from: number, to: number): void {
      ahead.set(from, to)
      for (let next = ahead.get(mark); next !== undefined; next = ahead.get(mark)) {
        ahead.delete(mark)
        mark = next
      }
    },
    get at(): number {
      return mark
    }
  }
}

export interface Download {
  session: Session
  path: string
  /** 링크를 따라간다(직접 고른 것) */
  follow: boolean
  root: string
  folder: string
  signal: AbortSignal
  chunk: number
  /** 조각의 자리. 채널의 파일들이 나눠 쓴다 */
  slots: Share
  /** 이 파일이 한꺼번에 청하는 조각 수의 위 */
  workers: number
  unknownMax: number
  /** 연 때의 크기를 받아도 되는지. 훑은 것보다 커졌으면 남은 공간을 다시 본다. 안 되면 던진다 */
  claim: (size: number) => Promise<void>
  /** 크기를 0이라고 한 파일에서 이만큼 더 받는다. 안 되면 던진다 */
  more: (bytes: number) => Promise<void>
  /** 서버의 파일을 열었다. 쓸 임시 파일과 어디부터 어디까지 받을지를 정한다. 없으면 새 임시 파일에 처음부터 */
  begin?: (opened: Opened) => Promise<Begun>
  /** 실패했을 때 임시 파일을 두는지(이어 받을 것) */
  keeps?: () => boolean
  progress: (bytes: number, watermark: number) => void
}

export interface Opened {
  size: number
  /** ms */
  modifiedAt: number
  /** 서버 파일의 권한(0~0777). setuid 같은 것은 뺀다. 서버가 알려 주지 않으면 없다 */
  mode?: number
  /** 연 서버 파일에서 position부터 length까지 읽는다. 그만큼 없으면 받은 수가 적다 */
  read(buffer: Buffer, length: number, position: number): Promise<number>
}

export interface Begun {
  path: string
  file: FileHandle
  /** 여기부터 받는다 */
  from: number
  /** 여기까지, 그리고 다 받으면 이 수정한 때(ms)를 준다 */
  size: number
  modifiedAt: number
}

const remoteError = (error: unknown): Error => {
  if (!(error instanceof SftpError)) return error as Error
  if (error.status === SFTP_STATUS.permissionDenied) return new DownloadError('permission')
  if (error.status === SFTP_STATUS.noSuchFile) return new DownloadError('not-found')
  return new DownloadError('failed')
}

const regular = (attrs: unknown): boolean => {
  const type = whole(attrsOf(attrs)['mode'], 0xffff) & 0o170000
  return type === 0 || type === S_IFREG
}

export async function downloadFile(job: Download): Promise<string> {
  const { session, path, signal } = job
  if (signal.aborted) throw new DownloadError('cancelled')
  // 여는 것만으로 sftp-server가 멈추는 것(FIFO)이 그사이 놓였을 수 있다
  const before = await (job.follow ? session.stat(path) : session.lstat(path)).catch((error: unknown) => Promise.reject(remoteError(error)))
  if (!regular(before)) throw new DownloadError('not-regular')
  const handle = await session.openRead(path).catch((error: unknown) => Promise.reject(remoteError(error)))
  if (!Buffer.isBuffer(handle)) throw new DownloadError('failed')

  let temp: string | undefined
  let file: FileHandle | undefined
  let over = false
  let abort = (): void => {}
  try {
    const attrs = await session.fstat(handle).catch((error: unknown) => Promise.reject(remoteError(error)))
    if (!regular(attrs)) throw new DownloadError('not-regular')
    const said = attrsOf(attrs)['mode']
    const mode = typeof said === 'number' ? whole(said, 0xffff) & 0o777 : undefined
    const found = whole(attrsOf(attrs)['size'], Number.MAX_SAFE_INTEGER)
    const changed = whole(attrsOf(attrs)['mtime'], 0xffffffff)
    /** 0이면 파일 끝 */
    const read = async (buffer: Buffer, at: number, length: number, position: number): Promise<number> => {
      let got: number
      try {
        got = await session.read(handle, buffer, at, length, position)
      } catch (error) {
        if (error instanceof SftpError && error.status === SFTP_STATUS.eof) return 0
        throw remoteError(error)
      }
      if (!Number.isInteger(got) || got < 0 || got > length) throw new DownloadError('failed')
      return got
    }
    const begin = job.begin ?? (async ({ size, modifiedAt }: Opened): Promise<Begun> => ({ ...(await createPart(job.root, job.folder)), from: 0, size, modifiedAt }))
    const begun = await begin({
      size: found,
      modifiedAt: changed * 1000,
      ...(mode !== undefined && { mode }),
      async read(buffer, length, position) {
        let at = 0
        while (at < length) {
          const got = await read(buffer, at, length - at, position + at)
          if (got === 0) break
          at += got
        }
        return at
      }
    })
    // 크기는 연 때의 것만큼만. 커지는 로그도 끝난다
    const { size, from } = begun
    const modified = Math.floor(begun.modifiedAt / 1000)
    temp = begun.path
    file = begun.file
    const out = file
    await job.claim(size)

    const write = async (buffer: Buffer, length: number, position: number): Promise<void> => {
      for (let done = 0; done < length; ) {
        if (over) return
        done += (await out.write(buffer, done, length - done, position + done).catch((error: unknown) => Promise.reject(localError(error)))).bytesWritten
      }
    }

    const mark = watermark(from)
    let received = from
    if (from) job.progress(received, mark.at)
    const sized = async (): Promise<void> => {
      let next = from
      const lane = async (): Promise<void> => {
        const buffer = Buffer.allocUnsafe(job.chunk)
        while (next < size && !over) {
          const release = await job.slots.take()
          try {
            if (next >= size || over) return
            const start = next
            const to = Math.min(start + job.chunk, size)
            next = to
            for (let at = start; at < to && !over; ) {
              const got = await read(buffer, 0, to - at, at)
              if (got === 0) throw new DownloadError('shrunk')
              await write(buffer, got, at)
              at += got
              received += got
              if (at === to) mark.add(start, to)
              job.progress(received, mark.at)
            }
          } finally {
            release()
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(job.workers, Math.ceil((size - from) / job.chunk)) }, lane))
    }
    /** 크기를 0이라고 하는 것은 끝까지 읽는다 */
    const unsized = async (): Promise<void> => {
      const buffer = Buffer.allocUnsafe(job.chunk)
      while (!over) {
        const release = await job.slots.take()
        const got = await read(buffer, 0, job.chunk, received).finally(release)
        if (got === 0) return
        if (received + got > job.unknownMax) throw new DownloadError('too-big')
        await job.more(got)
        await write(buffer, got, received)
        mark.add(received, received + got)
        received += got
        job.progress(received, mark.at)
      }
    }

    // 취소는 답을 기다리지 않는다. 청해 둔 것(많아야 조각 수만큼)은 와도 버린다
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new DownloadError('cancelled'))
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    })
    await Promise.race([size > 0 ? sized() : unsized(), cancelled])

    // 권한은 이름을 줄 때 정한다(partFile.ts). 여기서는 수정한 때만
    if (modified > 0) await out.utimes(new Date(), new Date(modified * 1000)).catch(() => {})
    await out.close().catch((error: unknown) => Promise.reject(localError(error)))
    file = undefined
    if (signal.aborted) throw new DownloadError('cancelled')
    return temp
  } catch (error) {
    over = true
    await file?.close().catch(() => {})
    if (temp && !job.keeps?.()) await removePart(temp)
    if (session.dead) throw new DownloadError('disconnected')
    if (error instanceof DownloadError || error instanceof FileError || error instanceof AskError) throw error
    throw localError(error)
  } finally {
    over = true
    signal.removeEventListener('abort', abort)
    // 답이 멈춘 서버를 기다리지 않는다
    void session.closeHandle(handle).catch(() => {})
  }
}

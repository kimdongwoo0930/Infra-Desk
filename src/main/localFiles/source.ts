// 올릴 것을 이 PC에서 읽는다. 쓰지 않는다
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { codeOf } from './downloadFolder'

export type SourceFailure = 'gone' | 'denied' | 'not-file' | 'unsafe' | 'failed'

export class SourceError extends Error {
  readonly kind: SourceFailure
  constructor(kind: SourceFailure) {
    super(kind)
    this.kind = kind
  }
}

const sourceError = (error: unknown): SourceError => {
  if (error instanceof SourceError) return error
  const code = codeOf(error)
  if (code === 'ENOENT' || code === 'ENOTDIR') return new SourceError('gone')
  if (code === 'EACCES' || code === 'EPERM') return new SourceError('denied')
  if (code === 'ELOOP') return new SourceError('not-file')
  return new SourceError('failed')
}

export interface LocalAttrs {
  kind: 'file' | 'dir' | 'link' | 'other'
  size: number
  /** ms */
  modifiedAt: number
  mode: number
}

/** follow: 링크가 가리키는 것 */
export async function localAttrs(path: string, follow: boolean): Promise<LocalAttrs> {
  try {
    const found = await (follow ? stat(path) : lstat(path))
    const kind = found.isFile() ? 'file' : found.isDirectory() ? 'dir' : found.isSymbolicLink() ? 'link' : 'other'
    return { kind, size: kind === 'file' ? found.size : 0, modifiedAt: Math.max(0, Math.floor(found.mtimeMs)), mode: found.mode }
  } catch (error) {
    throw sourceError(error)
  }
}

export async function localNames(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).sort()
  } catch (error) {
    throw sourceError(error)
  }
}

export interface SourceFile {
  size: number
  modifiedAt: number
  mode: number
  /** 읽은 수. 0이면 파일 끝 */
  read(buffer: Buffer, length: number, position: number): Promise<number>
  close(): Promise<void>
}

/**
 * 연 것이 보통 파일일 때만 돌려준다. follow: 직접 고른 링크. within: 고른 폴더 안의 것이면 그 폴더.
 * 훑은 뒤에 사이의 폴더가 링크로 바뀌어 밖의 파일을 올리지 않게 본다
 */
export async function openSource(path: string, { follow, within }: { follow: boolean; within?: string }): Promise<SourceFile> {
  try {
    if (within !== undefined) {
      const [root, folder] = await Promise.all([realpath(within), realpath(dirname(path))])
      if (folder !== root && !folder.startsWith(root.endsWith(sep) ? root : root + sep)) throw new SourceError('unsafe')
    }
    // 여는 것만으로 멈추는 것(FIFO)
    if (!follow && !(await lstat(path)).isFile()) throw new SourceError('not-file')
    // Windows에는 두 값이 없다
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (follow ? 0 : (constants.O_NOFOLLOW ?? 0)))
    try {
      const found = await file.stat()
      if (!found.isFile()) throw new SourceError('not-file')
      return {
        size: found.size,
        modifiedAt: Math.max(0, Math.floor(found.mtimeMs)),
        mode: found.mode,
        read: async (buffer, length, position) => (await file.read(buffer, 0, length, position).catch((error: unknown) => Promise.reject(sourceError(error)))).bytesRead,
        close: () => file.close().catch(() => {})
      }
    } catch (error) {
      await file.close().catch(() => {})
      throw error
    }
  } catch (error) {
    throw sourceError(error)
  }
}

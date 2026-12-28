// 받는 폴더: 쓸 수 있는지, 안에 무엇이 있는지, 남은 공간. 여기와 partFile.ts만 받는 곳을 만진다
import { constants } from 'node:fs'
import { access, lstat, readdir, realpath, stat, statfs } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { localKey } from '../../shared/rules/localName'

export type LocalFailure =
  | 'folder-missing'
  /** 권한이 없다. 맥이 접근을 막은 것도 */
  | 'folder-denied'
  /** 받는 폴더 밖을 가리키는 링크 */
  | 'unsafe'
  /** 그사이 같은 이름이 생겼다 */
  | 'exists'
  /** 덮어쓸 것이 보통 파일이 아니다 */
  | 'not-file'
  /** 덮어쓰기로 답한 뒤에 바뀌었다 */
  | 'changed'
  | 'disk-full'
  | 'failed'

export class LocalError extends Error {
  readonly kind: LocalFailure
  constructor(kind: LocalFailure) {
    super(kind)
    this.kind = kind
  }
}

export const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code

export function localError(error: unknown): LocalError {
  if (error instanceof LocalError) return error
  const code = codeOf(error)
  if (code === 'ENOSPC' || code === 'EDQUOT') return new LocalError('disk-full')
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new LocalError('folder-denied')
  if (code === 'ENOENT' || code === 'ENOTDIR') return new LocalError('folder-missing')
  return new LocalError('failed')
}

/** 받는 폴더의 진짜 경로. 사용자가 고른 폴더가 링크여도 된다 */
export async function openFolder(path: string): Promise<string> {
  try {
    const real = await realpath(path)
    if (!(await stat(real)).isDirectory()) throw new LocalError('folder-missing')
    await access(real, constants.W_OK)
    // 맥이 접근을 막은 폴더는 권한 비트로는 보이지 않는다
    await readdir(real)
    return real
  } catch (error) {
    throw localError(error)
  }
}

export interface Existing {
  name: string
  kind: 'file' | 'dir' | 'other'
}

/** 폴더 안의 것. 링크는 따라가지 않고 other */
export async function entriesIn(folder: string): Promise<Map<string, Existing>> {
  try {
    const found = await readdir(folder, { withFileTypes: true })
    return new Map(found.map((entry) => [localKey(entry.name), { name: entry.name, kind: entry.isFile() ? 'file' : entry.isDirectory() ? 'dir' : 'other' }]))
  } catch (error) {
    throw localError(error)
  }
}

/** 같은 이름 창에 보일 크기와 때. 링크는 따라가지 않는다. 그사이 없어졌으면 0 */
export async function infoOf(folder: string, name: string): Promise<{ size: number; modifiedAt: number }> {
  const found = await lstat(join(folder, name)).catch(() => undefined)
  return { size: found?.isFile() ? found.size : 0, modifiedAt: found ? Math.floor(found.mtimeMs) : 0 }
}

/** folder의 진짜 경로가 root이거나 그 안이어야 쓴다 */
export async function inside(root: string, folder: string): Promise<void> {
  const real = await realpath(folder).catch((error: unknown) => {
    throw localError(error)
  })
  if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) throw new LocalError('unsafe')
}

export async function freeBytes(folder: string): Promise<number> {
  const space = await statfs(folder)
  return space.bavail * space.bsize
}

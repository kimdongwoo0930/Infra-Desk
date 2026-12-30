// 우리만 쓰는 기록 파일을 여는 법. 심볼릭 링크를 따라가 쓰거나 지우지 않고, 다른 곳과 이어진 파일(하드 링크)에는 쓰지 않는다.
// 명령 기록과 모니터링 기록이 같이 쓴다
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, type FileHandle } from 'node:fs/promises'
import { platform } from '../system/platform'
import { errorCode } from './jsonDoc'

/** 우리 폴더가 아니면(링크 등) 쓰지도 지우지도 않는다 */
export async function ownDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!(await lstat(dir)).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' })
  if (platform().hasFileModes) await chmod(dir, 0o700)
}

/** 보통 파일만 연다. 링크는 따라가지 않는다 */
export async function openRegular(path: string, flags: number): Promise<FileHandle> {
  // O_NOFOLLOW가 없는 곳(Windows)을 위해 먼저 본다
  const before = await lstat(path).catch((error) => {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  })
  const blocked = (): Error => Object.assign(new Error('not a regular file'), { code: 'EEXIST' })
  if (before && !before.isFile()) throw blocked()
  const handle = await open(path, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600)
  const stats = await handle.stat()
  if (!stats.isFile() || stats.nlink > 1) {
    await handle.close()
    throw blocked()
  }
  return handle
}

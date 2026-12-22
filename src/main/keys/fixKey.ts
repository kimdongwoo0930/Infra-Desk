// 키 파일을 바꾸는 두 가지: 권한을 600으로, ~/.ssh로 옮기기
import { constants } from 'node:fs'
import { chmod, copyFile, link, mkdir, open, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { platform } from '../platform'
import { errorCode } from '../store/jsonDoc'

/** 링크는 따라가지 않는다 */
export async function setMode(path: string, mode: number): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    await handle.chmod(mode)
  } finally {
    await handle.close()
  }
}

export const sshTarget = (from: string, home: string): string => join(home, '.ssh', basename(from))

/** 같은 이름이 있으면 덮어쓰지 않고 EEXIST */
export async function moveFile(from: string, to: string): Promise<void> {
  try {
    await link(from, to)
  } catch (error) {
    // 다른 디스크처럼 링크를 못 거는 곳은 복사한다
    if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes(errorCode(error))) throw error
    await copyFile(from, to, constants.COPYFILE_EXCL)
    if (platform().hasFileModes) await chmod(to, 0o600)
  }
  await unlink(from)
}

/** ~/.ssh가 없으면 700으로 만든다. 있으면 건드리지 않는다 */
export async function ensureSshDir(home: string): Promise<void> {
  const dir = join(home, '.ssh')
  try {
    await mkdir(dir, { mode: 0o700 })
    if (platform().hasFileModes) await chmod(dir, 0o700)
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
  }
}

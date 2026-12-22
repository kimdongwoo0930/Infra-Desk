// 키 파일을 바꾸는 두 가지: 권한을 600으로, ~/.ssh로 옮기기
import { constants } from 'node:fs'
import { chmod, link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { platform } from '../platform'
import { errorCode } from '../store/jsonDoc'

/** 검사한 파일과 바꾸는 파일이 같은지 */
export interface FileId {
  dev: number
  ino: number
}

const changed = (): Error => Object.assign(new Error('파일이 바뀌었어요'), { code: 'ECHANGED' })

const assertSame = (info: FileId, expected: FileId): void => {
  if (info.dev !== expected.dev || info.ino !== expected.ino) throw changed()
}

/** 링크는 따라가지 않는다 */
export async function setMode(path: string, mode: number, expected: FileId): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    assertSame(await handle.stat(), expected)
    await handle.chmod(mode)
  } finally {
    await handle.close()
  }
}

export const sshTarget = (from: string, home: string): string => join(home, '.ssh', basename(from))

/** 다른 디스크처럼 링크를 못 거는 곳. 검사한 파일을 열어 그 내용을 새 파일에 쓴다 */
async function copyChecked(from: string, to: string, expected: FileId): Promise<void> {
  const source = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let data: Buffer | undefined
  try {
    assertSame(await source.stat(), expected)
    data = await source.readFile()
    // 같은 이름이 있으면 여기서 EEXIST. 남의 파일은 지우지 않는다
    const target = await open(to, 'wx', 0o600)
    try {
      if (platform().hasFileModes) await target.chmod(0o600)
      await target.writeFile(data)
      await target.sync()
    } catch (error) {
      await unlink(to).catch(() => {})
      throw error
    } finally {
      await target.close()
    }
  } finally {
    data?.fill(0)
    await source.close()
  }
}

/**
 * 같은 이름이 있으면 덮어쓰지 않고 EEXIST. 중간에 실패하면 새로 만든 것을 지우고 던진다.
 * 옮긴 파일의 식별 값을 돌려준다
 */
export async function moveFile(from: string, to: string, expected: FileId): Promise<FileId> {
  assertSame(await lstat(from), expected)
  let linked = true
  try {
    await link(from, to)
  } catch (error) {
    if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes(errorCode(error))) throw error
    linked = false
    await copyChecked(from, to, expected)
  }
  try {
    const made = await lstat(to)
    if (linked) assertSame(made, expected)
    assertSame(await lstat(from), expected)
    await unlink(from)
    return { dev: made.dev, ino: made.ino }
  } catch (error) {
    await unlink(to).catch(() => {})
    throw error
  }
}

/** ~/.ssh가 없으면 700으로 만든다. 있으면 건드리지 않는다. 새로 만들었으면 true */
export async function ensureSshDir(home: string): Promise<boolean> {
  const dir = join(home, '.ssh')
  try {
    await mkdir(dir, { mode: 0o700 })
    if (platform().hasFileModes) await chmod(dir, 0o700)
    return true
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
    return false
  }
}

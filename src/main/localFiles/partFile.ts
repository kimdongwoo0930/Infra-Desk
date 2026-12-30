// 받는 동안의 임시 파일과, 다 받은 뒤 진짜 이름 주기. 이미 있는 것은 덮어쓰기로 답한 것만 바뀐다
import { randomBytes } from 'node:crypto'
import { closeSync, constants, openSync } from 'node:fs'
import { chmod, lstat, mkdir, open, opendir, rename, unlink, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../store/jsonDoc'
import { changedSince, type Stamp } from '../../shared/rules/changed'
import { numbered } from '../../shared/rules/localName'
import { platform } from '../system/platform'
import { codeOf, inside, LocalError, localError } from './downloadFolder'

/** 같은 이름이 있으면. fail: 그만둔다. next: 다음 번호 */
export type Taken = 'fail' | 'next'
const NUMBERS_MAX = 1000

/** naming: 만들기 앞서 이름을 적는다. 돌려주는 것은 만들지 못했을 때 빼는 것 */
export async function createPart(root: string, folder: string, naming: (path: string) => () => void = () => () => {}): Promise<{ path: string; file: FileHandle }> {
  await inside(root, folder)
  const path = join(folder, `.infradesk-${randomBytes(12).toString('hex')}.part`)
  const forget = naming(path)
  try {
    // 적는 것과 만드는 것 사이에 다른 일이 끼지 않는다. 끼면 끌 때 지운 뒤에 만들어져 남는다
    // wx: 있는 것도 링크도 열지 않는다. 받는 동안은 나만 읽는다
    closeSync(openSync(path, 'wx', 0o600))
    // 'r+'는 만들지 않는다. 그사이 지웠으면 여기서 그만둔다
    return { path, file: await open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0)) }
  } catch (error) {
    await removePart(path)
    forget()
    throw localError(error)
  }
}

export const removePart = (path: string): Promise<void> => unlink(path).catch(() => {})

const kindAt = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return undefined
    throw localError(error)
  })

/** 이름을 주기 전에 권한을 정한다. 권한이 없는 디스크(exFAT)에서 안 되는 것은 넘어간다 */
const permit = async (temp: string, mode: number): Promise<void> => {
  if (platform().hasFileModes) await chmod(temp, mode).catch(() => {})
}

/** 읽을 수 있는 자리에는 실행도. 0644 → 0755, 0600 → 0700 */
const widest = (base: number): number => base | ((base & 0o444) >> 2)

/**
 * 받은 파일의 권한. 서버의 것을 따르되 allowed보다 넓히지 않고, 주인은 늘 읽는다.
 * onlyMine(관리자 권한으로 받은 것)은 주인의 것만
 */
const received = (server: number, allowed: number, onlyMine?: true): number => ((server & allowed) | 0o400) & (onlyMine ? 0o700 : 0o777)

/** 임시 파일에 이름을 준다. 돌려주는 것은 생긴 경로 */
export interface Placing {
  /** 덮어쓰기: 같은 이름 창에서 보여 준 것 */
  expected?: Stamp
  /**
   * 서버 파일의 권한(0~0777). 새 파일은 이 PC의 umask보다, 덮어쓰면 있던 파일보다 남에게 더 열지 않는다.
   * 모르면 새 파일은 나만, 덮어쓰면 있던 파일의 것
   */
  server?: number
  onlyMine?: true
  /** 이름을 주기 앞서 임시 파일에 할 일. 읽기 전용이 되기 전이다. 던지면 이름을 주지 않는다 */
  mark?: (temp: string) => Promise<unknown>
  /** 번호가 붙은 이름을 주기 앞서 */
  trying?: (name: string) => void
  /** 시험에서 바꿔 끼운다. Windows에서 백신 등이 잡고 있으면 잠깐 뒤에 다시 한다(replaceFile) */
  move?: typeof rename
}

export async function place(root: string, temp: string, folder: string, name: string, mode: Taken | 'overwrite', { expected, server, onlyMine, mark, trying, move = rename }: Placing = {}): Promise<string> {
  await inside(root, folder)
  // 표시 없이 진짜 이름이 되는 틈이 없게. 덮어쓰기의 '바뀌었는지'를 보는 것보다도 앞이다
  if (mark) {
    await mark(temp)
    // 느린 디스크에서는 몇 초다. 그사이 폴더가 링크로 바뀌었을 수 있다
    await inside(root, folder)
  }
  if (mode === 'overwrite') {
    const target = join(folder, name)
    const there = await kindAt(target)
    if (there) {
      if (!there.isFile()) throw new LocalError('not-file')
      const before = there.mode & 0o777
      await permit(temp, server === undefined ? (onlyMine ? 0o600 : before) : received(server, widest(before) | 0o700, onlyMine))
      // 바꿔 넣기 바로 앞에서 본다
      const now = expected && (await kindAt(target))
      if (expected && now && changedSince(expected, { size: now.size, modifiedAt: Math.floor(now.mtimeMs) })) throw new LocalError('changed')
      await replaceFile(temp, target, move).catch((error: unknown) => {
        throw localError(error)
      })
      return target
    }
    mode = 'fail'
  }
  for (let n = 0; n < NUMBERS_MAX; n++) {
    const target = join(folder, numbered(name, n, false))
    if (n > 0) trying?.(numbered(name, n, false))
    /** 이 PC에서 새 파일이 보통 갖는 권한(umask) */
    let usual: number
    try {
      // 빈 파일로 이름을 먼저 잡고 그 위에 바꿔 넣는다. rename만 하면 있던 것을 말없이 덮는다. 하드 링크가 없는 디스크에서도 된다
      const held = await open(target, 'wx')
      try {
        usual = (await held.stat()).mode & 0o777
      } finally {
        await held.close()
      }
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw localError(error)
      if (mode === 'fail') break
      continue
    }
    try {
      await permit(temp, server === undefined ? 0o600 : received(server, widest(usual), onlyMine))
      await replaceFile(temp, target, move)
      return target
    } catch (error) {
      await unlink(target).catch(() => {})
      throw localError(error)
    }
  }
  throw new LocalError('exists')
}

/** 읽지 못하면 비어 있다고 하지 않는다 */
async function isEmpty(path: string): Promise<boolean> {
  try {
    const folder = await opendir(path)
    try {
      return (await folder.read()) === null
    } finally {
      await folder.close()
    }
  } catch {
    return false
  }
}

/**
 * 폴더를 만든다. merge: 이미 있으면 그 안에 넣고 권한은 두어 둔다. 링크나 파일이면 그만둔다.
 * 새로 만드는 것의 권한: 서버의 것(server)에 주인의 것을 더하고 umask를 거친다
 * mark: 새로 만든 폴더에, 안을 채우기 전에 할 일. ours(앞에서 우리가 만든 것)이거나 비어 있는 폴더면 이미 있어도 한다.
 * 돌려주는 것은 쓸 폴더의 경로
 */
export async function makeFolder(root: string, parent: string, name: string, mode: Taken | 'merge', onlyMine = false, server?: number, mark?: (path: string) => Promise<unknown>, ours = false): Promise<string> {
  await inside(root, parent)
  for (let n = 0; n < NUMBERS_MAX; n++) {
    const path = join(parent, numbered(name, n, true))
    try {
      await mkdir(path, onlyMine ? 0o700 : server === undefined ? undefined : (server & 0o777) | 0o700)
      await mark?.(path)
      return path
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw localError(error)
    }
    if (mode === 'merge') {
      if (!(await kindAt(path))?.isDirectory()) throw new LocalError('unsafe')
      // 만들고 표시를 붙이기 전에 꺼졌을 수 있다. 그 뒤에 다시 받으면 빈 폴더와 합치게 된다
      if (mark && (ours || (await isEmpty(path)))) await mark(path)
      return path
    }
    if (mode === 'fail') break
  }
  throw new LocalError('exists')
}

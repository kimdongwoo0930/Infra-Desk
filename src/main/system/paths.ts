// `~`가 있는 경로를 다루는 곳. 홈 폴더는 받아서 쓴다. 저장하는 `~/…` 모양은 어느 OS에서나 같다
import { realpathSync, statSync } from 'node:fs'
import { platform } from './platform'
import { pathMaxChars } from '../../shared/config/limits'

/** Windows의 `\\서버\공유`(`\\?\`, `\\.\`도). 있는지 보기만 해도 그 서버로 로그인 정보가 갈 수 있다 */
export const isNetworkPath = (written: string): boolean => platform().os === 'windows' && /^[\\/]{2}/.test(written)

/** `~/…`나 절대 경로만 받는다. Windows의 절대 경로는 드라이브 글자만(`C:\\…`). 아니면 null */
export function expandPath(path: string, home: string): string | null {
  if (!path || path.length > pathMaxChars || path.includes('\0') || isNetworkPath(path)) return null
  const { os, path: paths } = platform()
  const windows = os === 'windows'
  const tilde = path.startsWith('~/') || (windows && path.startsWith('~\\'))
  const full = tilde ? paths.join(home, path.slice(2)) : path
  // 홈 폴더가 네트워크에 있는 PC가 있어서 `~/`를 푼 결과로는 막지 않는다
  const absolute = windows && !tilde ? /^[A-Za-z]:[\\/]/.test(full) : paths.isAbsolute(full)
  return absolute ? paths.normalize(full) : null
}

const real = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** folder 안의 경로면 folder부터의 경로 */
export function inside(path: string, folder: string): string | null {
  const { path: paths } = platform()
  for (const base of [folder, real(folder)]) {
    const rest = paths.relative(base, path)
    if (rest && rest !== '..' && !rest.startsWith(`..${paths.sep}`) && !paths.isAbsolute(rest)) return rest
  }
  return null
}

/** 저장하는 모양. 홈 아래는 `~/`로 */
export function tildify(path: string, home: string): string {
  const rest = inside(path, home)
  return rest === null ? path : `~/${rest.split(platform().path.sep).join('/')}`
}

const identity = (path: string): string | null => {
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return null
  }
}

/** 같은 파일을 가리키는 경로인지. 파일이 있으면 파일로, 없으면 글자로 비교한다 */
export function samePath(a: string, b: string): boolean {
  const found = identity(a)
  if (found !== null && found === identity(b)) return true
  return platform().foldsCase ? a.toLowerCase() === b.toLowerCase() : a === b
}

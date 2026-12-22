// `~`가 있는 경로를 다루는 곳. 홈 폴더는 받아서 쓴다
import { realpathSync } from 'node:fs'
import { isAbsolute, join, normalize, relative, sep } from 'node:path'

const PATH_MAX = 1024

/** `~/…`나 절대 경로만 받는다. 아니면 null */
export function expandPath(path: string, home: string): string | null {
  if (!path || path.length > PATH_MAX || path.includes('\0')) return null
  const full = path.startsWith('~/') ? join(home, path.slice(2)) : path
  return isAbsolute(full) ? normalize(full) : null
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
  for (const base of [folder, real(folder)]) {
    const rest = relative(base, path)
    if (rest && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)) return rest
  }
  return null
}

/** 저장하는 모양. 홈 아래는 `~/`로 */
export function tildify(path: string, home: string): string {
  const rest = inside(path, home)
  return rest === null ? path : `~/${rest.split(sep).join('/')}`
}

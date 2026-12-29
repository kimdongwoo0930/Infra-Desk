import { serverPathMaxBytes } from '../config/limits'
/**
 * 서버의 절대 경로에서 겹친 /와 . ..을 없앤다. ..은 글자만 보고 지워서 /링크/../x가 /x가 된다.
 * 셸의 cd와 같고, 정리한 경로를 화면에 보이고 그것을 연다. 쓰기와 삭제는 ..이 든 경로를 받지 않아야 한다
 */
export function normalizePath(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

export const joinPath = (folder: string, name: string): string => (folder === '/' ? `/${name}` : `${folder}/${name}`)

const bytes = new TextEncoder()
/**
 * UTF-8로 적을 수 없는 것. ssh2는 UTF-8이 아닌 바이트를 U+FFFD로 바꿔 주고, 짝 없는 서로게이트는 보낼 때 U+FFFD가 된다.
 * 그 경로를 서버에 보내면 다른 이름이 된다
 */
const UNSENDABLE = /[\uFFFD\p{Cs}]/u
/** 서버의 절대 경로로 받아도 되는 글인지. 화면이 보낸 것과 파일에서 읽은 것에 쓴다 */
export const isServerPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && !value.includes('\0') && !UNSENDABLE.test(value) && value.length <= serverPathMaxBytes && bytes.encode(value).length <= serverPathMaxBytes

/** 정리까지 된 경로. 앱이 적어 둔 것을 읽을 때 */
export const isCleanPath = (value: unknown): value is string => isServerPath(value) && normalizePath(value) === value

/** 터미널에 넣기만 해도 줄이 실행되거나 다른 글쇠가 되는 글자가 있다 */
export const runsWhenTyped = (path: string): boolean => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)

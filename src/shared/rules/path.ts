import { serverPathMaxBytes } from '../config/limits'
/** 서버의 절대 경로에서 겹친 /와 . ..을 없앤다 */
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
/** 서버의 절대 경로로 받아도 되는 글인지. 화면이 보낸 것과 파일에서 읽은 것에 쓴다 */
export const isServerPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && !value.includes('\0') && value.length <= serverPathMaxBytes && bytes.encode(value).length <= serverPathMaxBytes

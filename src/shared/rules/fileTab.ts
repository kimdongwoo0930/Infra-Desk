// 파일 탭의 id는 'file:' + 서버의 절대 경로. screen.json에는 이 id만 적는다
import { isServerPath, normalizePath } from './path'

const PREFIX = 'file:'

export const fileTabId = (path: string): string => `${PREFIX}${path}`

/** 파일 탭의 id면 그 경로. 정리하지 않은 경로와 폴더(/)는 받지 않는다 */
export function fileTabPath(id: string): string | undefined {
  if (!id.startsWith(PREFIX)) return undefined
  const path = id.slice(PREFIX.length)
  return isServerPath(path) && path !== '/' && normalizePath(path) === path ? path : undefined
}

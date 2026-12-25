// 빌드한 화면의 전용 주소와, 주소를 화면 폴더 안의 파일로 바꾸는 것. Electron을 가져오지 않는다
import { platform } from '../system/platform'

export const APP_SCHEME = 'app'
export const APP_HOST = 'infradesk'
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`
export const APP_INDEX = `${APP_ORIGIN}/index.html`

/** 화면 폴더 밖을 가리키거나 우리 주소가 아니면 null */
export function assetPath(root: string, url: string): string | null {
  let path: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== `${APP_SCHEME}:` || parsed.host !== APP_HOST) return null
    path = decodeURIComponent(parsed.pathname)
  } catch {
    return null
  }
  // 역슬래시는 Windows에서 구분자다
  if (path.includes('\\') || path.includes('\0')) return null
  const { isAbsolute, join, relative, sep } = platform().path
  const full = join(root, path)
  const inner = relative(root, full)
  if (!inner || inner === '..' || inner.startsWith(`..${sep}`) || isAbsolute(inner)) return null
  return full
}

/** 우리 화면의 주소인지. devUrl은 개발 서버로 열었을 때만 */
export function isAppUrl(url: string, devUrl?: string): boolean {
  try {
    const parsed = new URL(url)
    if (devUrl) return parsed.origin === new URL(devUrl).origin
    return parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST
  } catch {
    return false
  }
}

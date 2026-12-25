// 서버가 로그인 중에 보낸 글에서 Tailscale의 로그인 주소만 고른다. 글의 나머지는 어디에도 옮기지 않는다
import { bannerReadMaxChars, loginUrlMaxChars, tailscaleLoginOrigin, tailscaleLoginPath } from '../../config/ssh'

/** link는 로그인 사이트의 주소가 있었는지, url은 그중 열어도 되는 것 */
export function readBanner(banner: string): { link: boolean; url?: string } {
  let link = false
  // 빈칸, 제어 문자, 따옴표, 괄호 꺾쇠, ASCII 밖의 글자에서 끊는다
  for (const [token] of banner.slice(0, bannerReadMaxChars).matchAll(/https:\/\/[!#-;=?-~]+/g)) {
    if (!token.startsWith(`${tailscaleLoginOrigin}/`)) continue
    link = true
    const url = token.length <= loginUrlMaxChars ? URL.parse(token) : null
    if (
      url?.origin === tailscaleLoginOrigin &&
      !url.username &&
      !url.password &&
      !url.port &&
      tailscaleLoginPath.test(url.pathname) &&
      !url.search &&
      !url.hash
    ) {
      return { link, url: url.href }
    }
  }
  return { link }
}

export const loginUrlIn = (banner: string): string | undefined => readBanner(banner).url

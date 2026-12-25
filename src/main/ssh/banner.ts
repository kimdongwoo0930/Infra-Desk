// 서버가 로그인 중에 보낸 글에서 Tailscale의 로그인 주소만 고른다. 글의 나머지는 어디에도 옮기지 않는다
const ORIGIN = 'https://login.tailscale.com/'
/** 글의 앞부분만 본다 */
const READ_MAX = 16 * 1024
const URL_MAX = 2048

/** check 모드가 보내는 모양은 /a/영문숫자 하나다. 다른 경로(기기 추가 등)는 열지 않는다 */
const CHECK_PATH = /^\/a\/[A-Za-z0-9]+$/

/** link는 로그인 사이트의 주소가 있었는지, url은 그중 열어도 되는 것 */
export function readBanner(banner: string): { link: boolean; url?: string } {
  let link = false
  // 빈칸, 제어 문자, 따옴표, 괄호 꺾쇠, ASCII 밖의 글자에서 끊는다
  for (const [token] of banner.slice(0, READ_MAX).matchAll(/https:\/\/[!#-;=?-~]+/g)) {
    if (!token.startsWith(ORIGIN)) continue
    link = true
    const url = token.length <= URL_MAX ? URL.parse(token) : null
    if (
      url?.hostname === 'login.tailscale.com' &&
      !url.username &&
      !url.password &&
      !url.port &&
      CHECK_PATH.test(url.pathname) &&
      !url.search &&
      !url.hash
    ) {
      return { link, url: url.href }
    }
  }
  return { link }
}

export const loginUrlIn = (banner: string): string | undefined => readBanner(banner).url

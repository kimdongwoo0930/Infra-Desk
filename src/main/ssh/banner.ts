// 서버가 로그인 중에 보낸 글에서 Tailscale의 로그인 주소만 고른다. 글의 나머지는 어디에도 옮기지 않는다
const ORIGIN = 'https://login.tailscale.com/'
/** 글의 앞부분만 본다 */
const READ_MAX = 16 * 1024
const URL_MAX = 2048

export function loginUrlIn(banner: string): string | undefined {
  // 빈칸, 제어 문자, 따옴표, 괄호 꺾쇠, ASCII 밖의 글자에서 끊는다
  for (const [token] of banner.slice(0, READ_MAX).matchAll(/https:\/\/[!#-;=?-~]+/g)) {
    if (!token.startsWith(ORIGIN) || token.length > URL_MAX) continue
    const url = URL.parse(token)
    if (url && url.hostname === 'login.tailscale.com' && !url.username && !url.password && !url.port) return url.href
  }
  return undefined
}

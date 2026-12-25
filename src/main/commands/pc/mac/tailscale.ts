// 맥의 tailscale 자리
export { upCommand } from '../unix/tailscale'

/** 실행 파일을 찾는 자리. PATH는 믿지 않는다. 앞의 것부터 있는 것을 쓴다 */
export const candidates = (): readonly string[] => [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale'
]

/** [Tailscale 열기]가 여는 앱. 이 자리의 것만 연다 */
export const app = (): string | null => '/Applications/Tailscale.app'

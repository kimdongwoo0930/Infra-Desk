// 리눅스의 tailscale 자리
export { upCommand } from '../unix/tailscale'

/** 실행 파일을 찾는 자리. PATH는 믿지 않는다 */
export const candidates = (): readonly string[] => ['/usr/bin/tailscale']

/** 열 앱이 없다 */
export const app = (): string | null => null

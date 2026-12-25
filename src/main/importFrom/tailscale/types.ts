// 화면에 넘길 결과. 화면을 잇는 조각에서 src/shared/models로 옮긴다

export interface TailscaleImportDevice {
  /** MagicDNS 이름의 첫 마디(겹치면 전체). 없으면 컴퓨터 이름 */
  name: string
  /** 100.64.0.0/10의 IPv4 */
  ip: string
  /** Linux, macOS, Windows, iOS, Android, tvOS. 모르는 것은 온 글 그대로 */
  os: string
  online: boolean
  /** 꺼진 기기를 마지막으로 본 때. 모르면 없다 */
  lastSeenAt?: number
  /** Tailscale SSH가 켜져 있다 */
  ssh: boolean
  /** 휴대폰·태블릿·TV */
  mobile: boolean
  /** 추가할 수 없는 이유. 없으면 고를 수 있다. "이미 추가됨"은 화면을 잇는 조각에서 */
  blocked?: { reason: 'this-device' | 'mobile' | 'windows'; message: string }
}

export type TailscaleList =
  /** suggestedUser는 사용자 칸에 먼저 채울 값 (이 컴퓨터의 사용자 이름) */
  | { state: 'on'; tailnet: string; suggestedUser: string; devices: TailscaleImportDevice[] }
  | { state: 'off' }
  /** approval: 로그인은 했고 관리자의 승인을 기다린다 */
  | { state: 'logged-out'; approval: boolean }
  | { state: 'not-installed' }
  | { state: 'unreadable' }

// 무엇이 진짜로 켜졌는지. 만들 때마다 여기서 하나씩 켠다. 가짜 구현(dev:mock)은 전부 켜져 있다
export interface Features {
  /** 서버 추가의 연결 확인 */
  connectionCheck: boolean
  /** 서버 상태와 개요 값을 읽는 것 */
  serverStatus: boolean
  /** ~/.ssh/config에서 가져오기 */
  sshConfig: boolean
  /** Tailscale에서 가져오기 */
  tailscale: boolean
  /** 서버의 파일 보기 */
  files: boolean
  /** 터미널 */
  terminal: boolean
}

export const REAL_FEATURES: Features = {
  connectionCheck: true,
  serverStatus: false,
  sshConfig: false,
  tailscale: false,
  files: false,
  terminal: false
}

export const ALL_FEATURES: Features = {
  connectionCheck: true,
  serverStatus: true,
  sshConfig: true,
  tailscale: true,
  files: true,
  terminal: true
}

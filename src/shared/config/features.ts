// 무엇이 진짜로 켜졌는지. 만들 때마다 여기서 하나씩 켠다. 가짜 구현(dev:mock)은 전부 켜져 있다
export interface Features {
  /** 서버 추가의 연결 확인 */
  connectionCheck: boolean
  /** 서버에 자동으로 연결하고 상태를 읽는 것 */
  serverStatus: boolean
  /** CPU·디스크·포트·컨테이너 같은 값을 읽는 것 */
  metrics: boolean
  /** ~/.ssh/config에서 가져오기 */
  sshConfig: boolean
  /** Tailscale에서 가져오기 */
  tailscale: boolean
  /** 서버의 파일 보기 */
  files: boolean
  /** 서버의 파일을 편집기로 여는 것 */
  editor: boolean
  /** 편집기에서 고쳐 저장하는 것 */
  editorSave: boolean
  /** 다운로드와 업로드. 업로드는 아직 화면에 없다 */
  transfer: boolean
  /** 터미널 */
  terminal: boolean
  /** 터미널을 tmux로 열기 */
  tmux: boolean
  /** tmux가 없는 서버에 설치를 권하기 */
  tmuxInstall: boolean
  /** Docker 컨테이너 */
  containers: boolean
}

export const REAL_FEATURES: Features = {
  connectionCheck: true,
  serverStatus: true,
  metrics: false,
  sshConfig: true,
  tailscale: true,
  files: true,
  editor: true,
  editorSave: true,
  transfer: true,
  terminal: true,
  tmux: true,
  tmuxInstall: true,
  containers: false
}

export const ALL_FEATURES: Features = {
  connectionCheck: true,
  serverStatus: true,
  metrics: true,
  sshConfig: true,
  tailscale: true,
  files: true,
  editor: true,
  editorSave: true,
  transfer: true,
  terminal: true,
  tmux: true,
  tmuxInstall: true,
  containers: true
}

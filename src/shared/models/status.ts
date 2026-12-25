/** 자동 연결은 묻지 않고 그만둔다. 무엇이 있어야 하는지 */
export type InputNeed = 'password' | 'passphrase' | 'browser-login'

/** 연결할 때 한 번 읽은 것. 메모리에만 있다 */
export interface ServerInfo {
  os: string
  arch: string
  /** 이름에 못 쓰는 글자뿐이면 빈 글 */
  hostname: string
  /** 켜진 시각. 모르면 없다. 업타임은 여기서 계산한다 */
  bootedAt?: number
}

export type ServerStatus =
  /** 아직 상태를 읽는 기능이 없다 */
  | { kind: 'unknown' }
  | { kind: 'checking' }
  /** 연결 확인이 비밀번호, 키 암호, 브라우저 로그인을 기다리는 중. 메모리에만 */
  | { kind: 'input-needed'; need: InputNeed }
  | { kind: 'connected' }
  /** 지문을 묻는 중이거나 묻다 그만둠. 아직 로그인하지 않았다 */
  | { kind: 'trust-needed' }
  /** 전에 신뢰한 지문(또는 known_hosts)과 달라서 막음 */
  | { kind: 'key-changed'; since: number }
  | { kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused'; nextCheckAt?: number }
  | { kind: 'auth-failed'; since: number; reason: 'auth'; message: string }
  | { kind: 'tailscale-off'; since: number }

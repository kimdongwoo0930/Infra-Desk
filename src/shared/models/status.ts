import type { BlockReason } from './check'

/** 자동 연결은 묻지 않고 그만둔다. 무엇이 있어야 하는지 */
/** agent는 ssh-agent가 키 사용 승인을 기다리다 시간이 지남. keychain은 이 컴퓨터의 비밀 보관함이 답하지 않음 */
export type InputNeed = 'password' | 'passphrase' | 'browser-login' | 'agent' | 'keychain'

/** main이 아는 실패의 이유. 화면은 종류만 보고 짐작해서 말하지 않는다 */
export interface Why {
  /** 제목으로 쓸 한 줄 */
  detail: string
  /** 흔한 원인 */
  hints: string[]
  /** 할 일 */
  todo?: string[]
  /** 비밀번호를 보냈고 서버가 거절함(또는 보낸 뒤 끊음) */
  passwordRejected?: boolean
}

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
  /** limit: 저절로 하는 서명 부탁을 다 써서 멈춤. 없으면 승인을 받지 못한 것 */
  | { kind: 'input-needed'; need: InputNeed; limit?: { signs: number; minutes: number } }
  /** since는 지금 쥔 연결을 맺은 때. notes는 통과했지만 알아야 하는 로그인 단계의 글 */
  /** unsteady: 거듭 끊기던 서버가 다시 붙었고 아직 오래 붙어 있지 못했다. 알림만 미룬다 */
  | { kind: 'connected'; since: number; notes?: string[]; unsteady?: true }
  /** 지문을 묻는 중이거나 묻다 그만둠. 아직 로그인하지 않았다 */
  | { kind: 'trust-needed' }
  /** 전에 신뢰한 지문(또는 known_hosts)과 달라서 막음 */
  | { kind: 'key-changed'; since: number; reason: BlockReason; detail: string; todo?: string[] }
  /**
   * offline: 이 컴퓨터에 네트워크가 없음. dropped: 연결되자마자 서버가 끊음.
   * nextCheckAt은 다음에 저절로 확인하는 때. 없으면 예약이 없다.
   * returning: 네트워크가 막 돌아와 곧 확인하려고 기다리는 중
   */
  | ({ kind: 'unreachable'; since: number; reason: 'dns' | 'timeout' | 'refused' | 'offline' | 'dropped'; nextCheckAt?: number; returning?: true } & Why)
  /** agentRefused: ssh-agent가 서명하지 않았다. 승인하면 되는 것이라 다르게 말한다 */
  | ({ kind: 'auth-failed'; since: number; reason: 'auth'; agentRefused?: boolean } & Why)
  /** returning: Tailscale은 켜졌고 서버마다의 간격 때문에 곧 확인하려고 기다리는 중 */
  | { kind: 'tailscale-off'; since: number; returning?: true }

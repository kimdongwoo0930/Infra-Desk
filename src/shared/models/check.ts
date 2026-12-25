import type { HostKey, ServerDraft } from './server'

export type CheckStepId = 'dns' | 'port' | 'host-key' | 'auth' | 'facts'
export type CheckStepState = 'waiting' | 'running' | 'needs-trust' | 'needs-secret' | 'ok' | 'failed' | 'skipped'

/** 물어야 하는 것. 답은 화면 → main으로만 간다 */
export type SecretKind = 'password' | 'passphrase'

/** 지문 때문에 막은 이유 */
export type BlockReason = 'changed-app' | 'changed-known' | 'revoked' | 'stored-broken' | 'changed-while-trusting'

export interface CheckStep {
  id: CheckStepId
  state: CheckStepState
  detail?: string
  /** 실패했을 때 흔한 원인 */
  hints?: string[]
  /** 실패했을 때 할 일. 원인과 섞지 않는다 */
  todo?: string[]
  /** todo 안에서 터미널에 복사해 칠 부분 */
  command?: string
  /** 통과했지만 알아야 하는 것. 접힌 결과에도 남긴다 */
  notes?: string[]
  /** [입력 고치기]가 갈 칸. 없으면 단계를 보고 고른다 */
  fix?: 'user' | 'port' | 'method'
  /** 화면이 다르게 말해야 하는 실패. 글(detail)을 비교하지 않는다 */
  reason?: 'tailscale-off' | 'key-missing' | 'password-rejected' | 'agent-silent' | 'keychain-silent'
  /** 지문 때문에 막음 */
  blocked?: BlockReason
  /** 서버에 닿지 못한 실패. 로그인이 거절된 것과 다르다 */
  down?: boolean
  /** needs-secret일 때 */
  secret?: SecretKind
  /** 앞에 넣은(저장한) 것이 틀려서 다시 묻는다 */
  retry?: boolean
  /** Tailscale SSH가 브라우저 확인을 기다리는 중. https://login.tailscale.com/ 주소만 */
  loginUrl?: string
  /** 전에 신뢰한 키와 다름(trustedAt이 없으면 known_hosts의 키나 방금 보여준 키). 이때는 신뢰할 수도 저장할 수도 없다 */
  changedKey?: {
    trusted: HostKey & { trustedAt?: number }
    received: HostKey
    /** 같은 주소의 저장된 서버 중 지문이 다른 것. 자기 지문과 비교했으면 없다 */
    servers?: string[]
  }
}

export interface ConnectionCheck {
  id: string
  draft: Omit<ServerDraft, 'password'>
  steps: CheckStep[]
  /** 묻는 중이면 보여줄 지문, 지문을 통과했으면 저장할 값 */
  hostKey?: HostKey
  /** 지문을 어디서 신뢰했는지: 앱에 저장한 것, known_hosts, 방금 사용자 */
  hostKeySource?: 'app' | 'known_hosts' | 'user'
  result: 'running' | 'needs-trust' | 'needs-secret' | 'ok' | 'failed' | 'cancelled'
}

export interface SshConfigHost {
  alias: string
  host: string
  port: number
  user: string
  auth: { kind: 'key'; path: string } | { kind: 'agent'; identityAgent?: string } | { kind: 'password' }
  selectable: 'yes' | 'already-added' | 'not-a-server'
  keyMissing: boolean
}

export interface TailscaleDevice {
  name: string
  ip: string
  os: string
  online: boolean
  lastSeenAt?: number
  ssh: boolean
  /** 사용자 칸에 먼저 채울 값 */
  suggestedUser: string
  /** 휴대폰·태블릿. 서버로 추가할 수 없다 */
  mobile: boolean
  selectable: 'yes' | 'already-added' | 'this-device'
}

export interface TailscaleState {
  running: boolean
  tailnet: string
  devices: TailscaleDevice[]
}

import type { HostKey, ServerDraft } from './server'

export type CheckStepId = 'dns' | 'port' | 'host-key' | 'auth' | 'facts'
export type CheckStepState = 'waiting' | 'running' | 'needs-trust' | 'ok' | 'failed' | 'skipped'

export interface CheckStep {
  id: CheckStepId
  state: CheckStepState
  detail?: string
  hints?: string[]
  /** 화면이 다르게 말해야 하는 실패. 글(detail)을 비교하지 않는다 */
  reason?: 'tailscale-off' | 'key-missing'
  /** 전에 신뢰한 키와 다름. 이때는 신뢰할 수도 저장할 수도 없다 */
  changedKey?: { trusted: HostKey & { trustedAt: number }; received: HostKey }
}

export interface ConnectionCheck {
  id: string
  draft: Omit<ServerDraft, 'password'>
  steps: CheckStep[]
  hostKey?: HostKey
  result: 'running' | 'needs-trust' | 'ok' | 'failed' | 'cancelled'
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

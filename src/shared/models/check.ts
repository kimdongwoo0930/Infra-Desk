import type { HostKey, ServerDraft } from './server'

export type CheckStepId = 'dns' | 'port' | 'host-key' | 'auth' | 'facts'
export type CheckStepState = 'waiting' | 'running' | 'needs-trust' | 'ok' | 'failed' | 'skipped'

export interface CheckStep {
  id: CheckStepId
  state: CheckStepState
  detail?: string
  hints?: string[]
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
  auth: string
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
  selectable: 'yes' | 'already-added' | 'this-device'
}

export interface TailscaleState {
  running: boolean
  tailnet: string
  devices: TailscaleDevice[]
  hiddenMobile: number
}

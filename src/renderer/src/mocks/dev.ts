// 개발 메뉴의 상태 전환. api/index.ts가 개발 실행에서만 부른다
import type { DevScenario } from '../../../shared/dev'
import { abortChecks } from './check'
import { tailscaleChannel } from './importFrom'
import { KNOWN_HOSTS, makeDetail, seedAuthFailServer, seedGroups, unreachable } from './seed'
import { resetSettings } from './settings'
import { createState, emitAll, replaceState, type State } from './store'

function emptied(next: State): void {
  next.servers = []
  next.groups = seedGroups().filter((g) => g.isDefault)
  next.keys = []
  next.statuses = {}
  next.details = {}
  next.trustedHosts = new Set(KNOWN_HOSTS)
  next.monitoringBytes = 0
  next.commandCount = 0
}

const apply: Record<DevScenario, (next: State) => void> = {
  normal: () => {},
  empty: emptied,
  loading: (next) => {
    for (const { id } of next.servers) {
      next.statuses[id] = { kind: 'checking' }
      next.details[id] = { snapshot: null, base: null, history: [], attempts: [] }
    }
  },
  unreachable: (next) => {
    const down = unreachable(Date.now())
    next.statuses['discord-bot'] = down.status
    next.details['discord-bot'] = { ...makeDetail('discord-bot', down.readAt), attempts: down.attempts }
  },
  'auth-failed': (next) => {
    const server = seedAuthFailServer()
    next.servers.push(server)
    next.statuses[server.id] = { kind: 'auth-failed', since: Date.now(), reason: 'auth', message: 'Permission denied (publickey)' }
    next.details[server.id] = makeDetail(server.id, Date.now())
  },
  'tailscale-off': (next) => {
    next.tailscaleRunning = false
    for (const server of next.servers) {
      if (server.viaTailscale) next.statuses[server.id] = { kind: 'tailscale-off', since: Date.now() }
    }
  },
  'no-ssh-config': (next) => {
    emptied(next)
    next.sshConfigMissing = true
  },
  'first-run': (next) => {
    emptied(next)
    resetSettings()
  }
}

export function applyScenario(scenario: DevScenario): void {
  const next = createState()
  apply[scenario](next)
  abortChecks()
  replaceState(next)
  emitAll()
  tailscaleChannel.emit()
}

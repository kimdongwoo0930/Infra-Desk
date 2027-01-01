// 개발 메뉴의 상태 전환. api/index.ts가 개발 실행에서만 부른다
import type { DevScenario } from '../../../shared/config/dev'
import { abortChecks, AUTH_FAILURE } from './check'
import { CONTAINER_CASES } from './containers'
import { tailscaleChannel } from './importFrom'
import { firstRead } from './servers'
import { KEY_BLOCKS, KNOWN_HOSTS, makeDetail, seedAuthFailServer, seedGroups, unreachable } from './seed'
import { resetSettings } from './settings'
import { createState, emitAll, replaceState, setStatus, state, type State } from './store'
import { FIRST_CHECK_MS } from './timing'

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
      next.details[id] = { snapshot: null, base: null, history: [], attempts: [], failures: 0 }
    }
  },
  // 아래 셋은 연결된 채로 바꾼 뒤 상태를 바꿔서, 실제처럼 알림이 뜨게 한다 (later)
  unreachable: () => {},
  'auth-failed': (next) => {
    const server = seedAuthFailServer()
    next.servers.push(server)
    next.statuses[server.id] = { kind: 'connected', since: Date.now() }
    next.details[server.id] = makeDetail(server.id, Date.now())
  },
  'host-key': () => {},
  'key-revoked': () => {},
  'key-broken': () => {},
  'key-while-trusting': () => {},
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
  // 경우마다 서버 하나씩. 컨테이너 탭을 열어 본다
  containers: (next) => {
    next.groups.push({ id: 'containers', name: '컨테이너 경우', order: next.groups.length, isDefault: false, collapsed: false })
    CONTAINER_CASES.forEach(({ id, name }, order) => {
      next.servers.push({ ...next.servers[1]!, id, name, groupId: 'containers', order, host: id, user: 'ubuntu' })
      next.statuses[id] = { kind: 'connected', since: Date.now() }
      next.details[id] = makeDetail(id, Date.now())
    })
  },
  'first-run': (next) => {
    emptied(next)
    resetSettings()
  }
}

const keyBlock = (reason: keyof typeof KEY_BLOCKS): void =>
  setStatus('api-gateway', { kind: 'key-changed', since: Date.now(), reason, ...KEY_BLOCKS[reason] })

/** 화면이 연결된 상태를 받은 뒤에 바뀐다 */
const later: Partial<Record<DevScenario, () => void>> = {
  unreachable: () => {
    const down = unreachable(Date.now())
    state.details['discord-bot'] = {
      ...makeDetail('discord-bot', down.readAt),
      attempts: down.attempts,
      failures: down.failures
    }
    setStatus('discord-bot', down.status)
  },
  'auth-failed': () =>
    setStatus('oci-db', { kind: 'auth-failed', since: Date.now(), reason: 'auth', ...AUTH_FAILURE.key }),
  'host-key': () => keyBlock('changed-app'),
  'key-revoked': () => keyBlock('revoked'),
  'key-broken': () => keyBlock('stored-broken'),
  'key-while-trusting': () => keyBlock('changed-while-trusting')
}

/** 꺼진 Tailscale을 켠 것처럼: 확인 중을 거쳐 연결됨. 그동안 읽은 값은 남는다 */
function tailscaleOn(): void {
  const target = state
  const ids = Object.entries(state.statuses)
    .filter(([, status]) => status.kind === 'tailscale-off')
    .map(([id]) => id)
  target.tailscaleRunning = true
  for (const id of ids) setStatus(id, { kind: 'checking' })
  tailscaleChannel.emit()
  window.setTimeout(() => {
    if (target !== state) return
    for (const id of ids) {
      const server = state.servers.find((s) => s.id === id)
      if (!server) continue
      // 꺼져 있는 동안 추가한 서버는 이번이 첫 확인이다
      if (state.details[id]?.snapshot) setStatus(id, { kind: 'connected', since: Date.now() })
      else firstRead(server)
    }
  }, FIRST_CHECK_MS)
}

export function applyScenario(scenario: DevScenario): void {
  if (scenario === 'normal' && !state.tailscaleRunning) return tailscaleOn()
  const next = createState()
  apply[scenario](next)
  abortChecks()
  replaceState(next)
  emitAll()
  tailscaleChannel.emit()
  const change = later[scenario]
  if (change) window.setTimeout(() => state === next && change(), 600)
}

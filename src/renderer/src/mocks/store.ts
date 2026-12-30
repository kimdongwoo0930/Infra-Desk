// 가짜 구현의 메모리 상태. 앱을 끄면 서버·그룹·키 변경은 사라진다
import type {
  ConnectionCheck,
  Server,
  ServerGroup,
  ServerInfo,
  ServerOverview,
  ServerStatus,
  ServerSummary,
  SshKey,
  Unsubscribe
} from '../../../shared/models'
import {
  type Detail,
  KNOWN_HOSTS,
  makeDetail,
  seedGroups,
  seedKeys,
  seedServers,
  unreachable
} from './seed'
import { LATENCY_MS } from './timing'

export interface State {
  groups: ServerGroup[]
  servers: Server[]
  keys: SshKey[]
  statuses: Record<string, ServerStatus>
  details: Record<string, Detail>
  checks: Map<string, { check: ConnectionCheck; timer?: number; savedId?: string; answered?: boolean }>
  trustedHosts: Set<string>
  tailscaleRunning: boolean
  sshConfigMissing: boolean
  monitoringBytes: number
  commandCount: number
}

export function createState(): State {
  const now = Date.now()
  const servers = seedServers()
  const statuses: State['statuses'] = {}
  const details: State['details'] = {}
  for (const { id } of servers) {
    statuses[id] = { kind: 'connected', since: now - 3 * 60 * 60_000 }
    details[id] = makeDetail(id, now)
  }
  const down = unreachable(now)
  statuses['batch-worker'] = down.status
  details['batch-worker'] = { ...makeDetail('batch-worker', down.readAt), attempts: down.attempts, failures: down.failures }
  return {
    groups: seedGroups(),
    servers,
    keys: seedKeys(),
    statuses,
    details,
    checks: new Map(),
    trustedHosts: new Set([...KNOWN_HOSTS, ...servers.map((s) => s.host)]),
    tailscaleRunning: true,
    sshConfigMissing: false,
    // SetMonitoring, SetData 화면의 값
    monitoringBytes: 38 * 1024 * 1024,
    commandCount: 1284
  }
}

export let state = createState()

export function replaceState(next: State): void {
  state = next
}

export const delay = (ms = LATENCY_MS): Promise<void> => new Promise((r) => window.setTimeout(r, ms))

/** 구독하면 잠깐 뒤 지금 값을 한 번 주고, 그 뒤로 바뀔 때마다 준다 */
export function channel<T>(read: () => T, firstDelay = LATENCY_MS) {
  const subscribers = new Set<(value: T) => void>()
  const send = (cb: (value: T) => void): void => cb(structuredClone(read()))
  return {
    subscribe(cb: (value: T) => void): Unsubscribe {
      // 같은 함수를 두 번 구독해도 따로 끊을 수 있게 감싼다
      const subscriber = (value: T): void => cb(value)
      subscribers.add(subscriber)
      const timer = window.setTimeout(() => send(subscriber), firstDelay)
      return () => {
        window.clearTimeout(timer)
        subscribers.delete(subscriber)
      }
    },
    emit(): void {
      subscribers.forEach(send)
    }
  }
}

export const listChannel = channel<null>(() => null)
export const statusChannel = channel(() => state.statuses)

/** 진짜의 "연결할 때 읽은 것"과 같은 모양. 읽어 둔 값에서 만든다 */
export const readInfos = (): Record<string, ServerInfo> =>
  Object.fromEntries(
    Object.entries(state.details).flatMap(([id, { snapshot }]) => {
      const name = state.servers.find((s) => s.id === id)?.name
      return snapshot && name ? [[id, { os: snapshot.facts.os!, arch: snapshot.facts.arch!, hostname: name, bootedAt: snapshot.facts.bootedAt }]] : []
    })
  )

export const summaryChannel = channel(() => {
  const all: Record<string, ServerSummary> = {}
  for (const [id, { snapshot }] of Object.entries(state.details)) {
    if (snapshot && state.statuses[id]?.kind === 'connected') {
      const { cpuPercent, memory, disks, readAt } = snapshot
      const root = disks?.find((d) => d.mount === '/')
      all[id] = {
        cpuPercent,
        ...(memory && { memoryPercent: Math.round((memory.used / memory.total) * 100) }),
        ...(root && { diskPercent: Math.round((root.used / root.total) * 100) }),
        readAt
      }
    }
  }
  return all
})

export function readOverview(serverId: string): ServerOverview {
  const detail = state.details[serverId]
  return {
    snapshot: detail?.snapshot ?? null,
    lastHour: detail?.history ?? [],
    attempts: detail?.attempts ?? []
  }
}

/** 지켜보는 개요마다 하나씩 */
export const overviewWatchers = new Set<() => void>()

export function emitAll(): void {
  listChannel.emit()
  statusChannel.emit()
  summaryChannel.emit()
  overviewWatchers.forEach((send) => send())
}

export function setStatus(id: string, status: ServerStatus): void {
  state.statuses = { ...state.statuses, [id]: status }
  statusChannel.emit()
  summaryChannel.emit()
  overviewWatchers.forEach((send) => send())
}

let sequence = 0
export const newId = (prefix: string): string => `${prefix}-${++sequence}`

export const fail = (code: string, message: string) => ({ ok: false as const, code, message })
export const ok = <T>(value: T) => ({ ok: true as const, value })

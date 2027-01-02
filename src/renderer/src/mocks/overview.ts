// 5초(설정값)마다 연결된 서버의 값을 바꾼다. 왼쪽 목록과 개요가 같은 값을 읽는다
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { keepLastHour, recordDue } from '../../../shared/rules/monitoring'
import type { ServerSnapshot } from '../../../shared/models'
import { getSettings } from './settings'
import { makeContainers, mockChange, mockRemove, MOCK_ENV, MOCK_ENV_VALUES, mockLine, mockLog } from './containers'
import { composeMock, mockRedeploys } from './compose'
import { boardMock } from './board'
import { reviveMock } from './revive'
import { toPoint } from './seed'
import { delay, overviewWatchers, readOverview, state, statusChannel, summaryChannel } from './store'
import { retryLater } from './retry'
import { HOUR, MINUTE, OVERVIEW_FIRST_MS, SECOND } from './timing'

const jitter = (value: number, ratio: number): number => value * (1 + (Math.random() * 2 - 1) * ratio)

function read(base: ServerSnapshot, now: number): ServerSnapshot {
  return {
    ...base,
    readAt: now,
    ...(base.cpuPercent !== undefined && { cpuPercent: Math.min(100, Math.round(jitter(base.cpuPercent, 0.2))) }),
    ...(base.memory && { memory: { ...base.memory, used: jitter(base.memory.used, 0.01) } }),
    ...(base.network && { network: { rxPerSec: jitter(base.network.rxPerSec, 0.25), txPerSec: jitter(base.network.txPerSec, 0.25) } })
  }
}

/** 응답 없는 서버는 간격을 늘려 가며 다시 확인한다 */
function retry(id: string, now: number): void {
  const status = state.statuses[id]
  if (status?.kind !== 'unreachable') return
  // 설정의 최댓값을 줄였으면 다음 확인도 당긴다
  const latest = now + getSettings().servers.retryMaxMin * MINUTE
  const next = status.nextCheckAt ?? now
  if (next > latest) {
    state.statuses = { ...state.statuses, [id]: { ...status, nextCheckAt: latest } }
    statusChannel.emit()
  } else if (next <= now) {
    retryLater(id, now)
    statusChannel.emit()
  }
}

function tick(): void {
  const now = Date.now()
  for (const [id, detail] of Object.entries(state.details)) {
    retry(id, now)
    if (state.statuses[id]?.kind !== 'connected' || !detail.base) continue
    detail.snapshot = read(detail.base, now)
    // 화면 값은 자주 바뀌어도 기록은 평소 간격으로 남긴다
    const { normalMin, watchingSec } = getSettings().monitoring
    if (recordDue(detail.history.at(-1)?.at, now, normalMin, watchingSec)) {
      detail.history = keepLastHour([...detail.history, toPoint(detail.snapshot, now, normalMin)], now)
    }
  }
  summaryChannel.emit()
  overviewWatchers.forEach((send) => send())
}

export function startTicking(): void {
  window.setTimeout(() => {
    tick()
    startTicking()
  }, getSettings().monitoring.watchingSec * SECOND)
}

/** 비밀번호를 넣은 서버 */
const unlocked = new Set<string>()

const containerSecretsMockMs = 5 * 60_000

export const containers: InfraDeskApi['containers'] = {
  ...composeMock(() => overviewWatchers.forEach((send) => send()), () => delay(600)),
  ...boardMock(),
  ...reviveMock(() => delay(900), () => overviewWatchers.forEach((send) => send())),
  watch(serverId, _kind, cb) {
    let bornAt: number | undefined
    const send = (): void => {
      const snapshot = state.details[serverId]?.snapshot
      if (!snapshot) return cb({})
      bornAt ??= snapshot.readAt
      const redeploys = mockRedeploys(serverId)
      cb({ ...makeContainers(serverId, bornAt, snapshot.readAt, unlocked.has(serverId)), ...(redeploys && { redeploys }) })
    }
    overviewWatchers.add(send)
    send()
    return () => void overviewWatchers.delete(send)
  },
  refresh: async () => delay(),
  // 아무 비밀번호나 맞다. 'wrong'만 틀린 것
  async unlock(serverId, password) {
    await delay()
    if (password === 'wrong') return { ok: false, code: 'failed', message: '비밀번호가 맞지 않아요' }
    unlocked.add(serverId)
    overviewWatchers.forEach((send) => send())
    return { ok: true, value: {} }
  },
  cancel: async () => {},
  async change(serverId, containerId, change) {
    const snapshot = () => state.details[serverId]?.snapshot
    const at = snapshot()?.readAt ?? Date.now()
    return mockChange(serverId, containerId, change, makeContainers(serverId, at, at, true), () => overviewWatchers.forEach((send) => send()), () => delay(2500))
  },
  onEnvCleared: () => () => {},
  async remove(serverId, containerId) {
    return mockRemove(serverId, containerId, () => overviewWatchers.forEach((send) => send()), () => delay(1500))
  },
  logs(serverId, _containerId, { follow, since }, on) {
    const now = Date.now()
    let n = 0
    let timer: number | undefined
    const stopped = state.details[serverId]?.snapshot === undefined
    const first = window.setTimeout(() => {
      on({ key: 1, lines: since ? [] : mockLog(240, now), ...(!follow && { ended: 'stopped', exit: 0 }) })
      if (follow && !stopped) timer = window.setInterval(() => on({ key: 1, lines: [mockLine(++n, Date.now())] }), 1500)
    }, 100)
    return {
      opened: delay().then(() => ({ state: 'ok' as const })),
      close() {
        clearTimeout(first)
        clearInterval(timer)
      }
    }
  },
  saveLog: async () => ({ ok: true, value: 'api-20270101-101500.log' }),
  openEnv: async () => {
    await delay()
    const mask = getSettings().containers.maskEnv
    return { state: 'ok', rows: MOCK_ENV.map((row) => (!mask && row.revealable ? { ...row, revealable: false, value: MOCK_ENV_VALUES[row.at] } : row)) }
  },
  revealEnv: async (_serverId, _containerId, at) => MOCK_ENV_VALUES[at],
  closeEnv: async () => {},
  // 컨테이너 경우의 서버는 비밀번호 없는 sudo, 나머지는 비밀번호를 묻는 sudo. 'wrong'만 틀린 비밀번호다
  askSecrets: async (serverId) => (serverId.startsWith('ct-') ? 'confirm' : 'password'),
  async unlockSecrets(_serverId, _containerId, password) {
    await delay()
    if (password === 'wrong') return { state: 'failed', message: '비밀번호가 틀렸거나 sudo를 쓸 수 없는 계정이에요' }
    return { state: 'ok', rows: MOCK_ENV.map((row) => (row.locked ? { ...row, revealable: true } : row)), ms: containerSecretsMockMs }
  },
  cancelSecrets: async () => {}
}

export const monitoring: InfraDeskApi['monitoring'] = {
  watch: (serverId, cb) => overview.watch(serverId, cb),
  async history(serverId, range) {
    const to = Date.now()
    const from = to - (range === '1h' ? HOUR : range === '24h' ? 24 * HOUR : 7 * 24 * HOUR)
    const points = state.details[serverId]?.history ?? []
    return {
      from,
      to,
      stepMs: range === '1h' ? 0 : range === '24h' ? 5 * MINUTE : HOUR,
      buckets: points
        .filter((p) => p.at >= from)
        .map(({ at, intervalMin: _, ...values }) => ({ at, values: Object.fromEntries(Object.entries(values).map(([key, v]) => [key, [v, v]])) }))
    }
  }
}

export const overview: InfraDeskApi['overview'] = {
  watch(serverId, cb) {
    const send = (): void => cb(structuredClone(readOverview(serverId)))
    const start = (): void => {
      overviewWatchers.add(send)
      send()
    }
    // 읽어 둔 값이 있거나 읽을 수 없는 서버면 바로 준다
    const status = state.statuses[serverId]?.kind
    const known = state.details[serverId]?.snapshot || (status !== 'connected' && status !== 'checking')
    const timer = known ? undefined : window.setTimeout(start, OVERVIEW_FIRST_MS)
    if (known) start()
    return () => {
      window.clearTimeout(timer)
      overviewWatchers.delete(send)
    }
  },
  summaries: (cb) => summaryChannel.subscribe(cb),
  cards(cb) {
    const send = (): void =>
      cb(
        Object.fromEntries(
          Object.keys(state.statuses).map((id) => {
            const { snapshot, lastHour } = readOverview(id)
            const bootedAt = snapshot?.facts.bootedAt
            const root = snapshot?.disks?.find((d) => d.mount === '/')
            return [
              id,
              {
                ...(snapshot && { readAt: snapshot.readAt, cpuPercent: snapshot.cpuPercent }),
                ...(snapshot?.memory && { memoryPercent: Math.round((snapshot.memory.used / snapshot.memory.total) * 100) }),
                ...(root && { diskPercent: Math.round((root.used / root.total) * 100) }),
                ...(bootedAt !== undefined && { bootedAt }),
                lastHour: structuredClone(lastHour)
              }
            ]
          })
        )
      )
    overviewWatchers.add(send)
    send()
    return () => void overviewWatchers.delete(send)
  },
  // 예시의 포트는 이름을 다 안다
  portNames: async () => ({ ok: true, value: 'done' }),
  portUnlock: async () => ({ ok: true, value: true }),
  portCancel: async () => {}
}

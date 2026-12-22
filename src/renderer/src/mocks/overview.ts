// 5초(설정값)마다 연결된 서버의 값을 바꾼다. 왼쪽 목록과 개요가 같은 값을 읽는다
import type { InfraDeskApi } from '../../../shared/api'
import type { ServerSnapshot } from '../../../shared/models'
import { getSettings } from './settings'
import { toPoint } from './seed'
import { overviewWatchers, readOverview, state, statusChannel, summaryChannel } from './store'
import { retryLater } from './retry'
import { HOUR, MINUTE, OVERVIEW_FIRST_MS, SECOND } from './timing'

const jitter = (value: number, ratio: number): number => value * (1 + (Math.random() * 2 - 1) * ratio)

function read(base: ServerSnapshot, now: number): ServerSnapshot {
  return {
    ...base,
    readAt: now,
    cpuPercent: Math.min(100, Math.round(jitter(base.cpuPercent, 0.2))),
    memory: { ...base.memory, used: jitter(base.memory.used, 0.01) },
    network: {
      rxPerSec: jitter(base.network.rxPerSec, 0.25),
      txPerSec: jitter(base.network.txPerSec, 0.25)
    }
  }
}

/** 응답 없는 서버는 간격을 늘려 가며 다시 확인한다 */
function retry(id: string, now: number): void {
  const status = state.statuses[id]
  if (status?.kind !== 'unreachable') return
  // 설정의 최댓값을 줄였으면 다음 확인도 당긴다
  const latest = now + getSettings().servers.retryMaxMin * MINUTE
  if (status.nextCheckAt > latest) {
    state.statuses = { ...state.statuses, [id]: { ...status, nextCheckAt: latest } }
    statusChannel.emit()
  } else if (status.nextCheckAt <= now) {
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
    const last = detail.history.at(-1)
    if (!last || now - last.at >= getSettings().monitoring.normalMin * MINUTE) {
      const all = [...detail.history, toPoint(detail.snapshot, now, getSettings().monitoring.normalMin)]
      // 한 시간보다 앞의 점도 하나는 남겨 선을 잇는다
      detail.history = all.slice(Math.max(0, all.findIndex((p) => now - p.at <= HOUR) - 1))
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
  summaries: (cb) => summaryChannel.subscribe(cb)
}

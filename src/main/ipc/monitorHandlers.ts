// 모니터링을 화면에 잇는다. 어느 창이 무엇을 보고 있는지 여기서 알고, 가려지거나 접힌 창은 "보고 있다"에서 뺀다.
// 바뀐 서버의 것만, 보이는 창에만 보낸다. monitor가 없으면(기능 꺼짐) 아무것도 하지 않는다. Electron을 가져오지 않는다
import { EVENTS, INVOKE } from '../../shared/bridge/bridge'
import type { HistoryRange, MonitoringHistory, ServerOverview, ServerSummary } from '../../shared/models/overview'
import { secondMs } from '../../shared/config/time'
import { RANGES } from '../monitoring/history/summarize'
import type { Monitor } from '../monitoring/monitor'
import { isId } from './validate'

export interface MonitorViewDeps {
  monitor: () => Monitor | undefined
  servers: () => string[]
  watchingSec: () => number
  /** 열린 창 */
  windows: () => number[]
  /** 창이 화면에 보인다(숨기거나 접지 않았다) */
  visible: (owner: number) => boolean
  send: (owner: number, channel: string, payload: unknown) => void
}

const empty = (): ServerOverview => ({ snapshot: null, lastHour: [], attempts: [] })

export function createMonitorViews({ monitor, servers, watchingSec, windows, visible, send }: MonitorViewDeps) {
  /** 창 → 서버 → 화면의 구독 수 */
  const watching = new Map<number, Map<string, { count: number; release: () => void }>>()
  const known = (id: unknown): id is string => isId(id) && servers().includes(id)

  function watch(owner: number, id: unknown): void {
    const found = monitor()
    if (!found || !known(id)) return
    const mine = watching.get(owner) ?? new Map<string, { count: number; release: () => void }>()
    watching.set(owner, mine)
    const entry = mine.get(id)
    if (entry) entry.count++
    else mine.set(id, { count: 1, release: found.want(id, () => (visible(owner) ? watchingSec() * secondMs : undefined)) })
    send(owner, EVENTS.overviewChanged, { id, overview: found.overview(id) })
  }

  function unwatch(owner: number, id: unknown): void {
    const mine = watching.get(owner)
    const entry = isId(id) ? mine?.get(id) : undefined
    if (!entry || --entry.count > 0) return
    entry.release()
    mine!.delete(id as string)
  }

  function summaries(): Record<string, ServerSummary> {
    const found = monitor()
    if (!found) return {}
    return Object.fromEntries(servers().flatMap((id) => {
      const summary = found.summary(id)
      return summary ? [[id, summary]] : []
    }))
  }

  const views = {
    watch,
    unwatch,
    summaries,
    now: (id: unknown): ServerOverview => (known(id) ? (monitor()?.overview(id) ?? empty()) : empty()),

    async history(id: unknown, range: unknown): Promise<MonitoringHistory> {
      const found = monitor()
      if (!found || !known(id) || typeof range !== 'string' || !Object.hasOwn(RANGES, range)) return { from: 0, to: 0, stepMs: 0, buckets: [] }
      return found.history(id, range as HistoryRange)
    },

    /** 창이 새로 고쳐지거나 없어졌다 */
    closeOwner(owner: number): void {
      for (const { release } of watching.get(owner)?.values() ?? []) release()
      watching.delete(owner)
    },

    /** 창을 숨기거나 접었거나 다시 보인다 */
    visibility(owner: number): void {
      const found = monitor()
      if (!found) return
      const shown = visible(owner)
      for (const id of watching.get(owner)?.keys() ?? []) {
        if (!shown) {
          found.replan(id)
          continue
        }
        send(owner, EVENTS.overviewChanged, { id, overview: found.overview(id) })
        found.poke(id)
      }
      // 가려진 동안 보내지 않은 것
      if (shown) for (const id of servers()) send(owner, EVENTS.summaryChanged, { id, summary: found.summary(id) })
    },

    /** 그 서버의 값이 바뀌었다 */
    changed(id: string): void {
      const found = monitor()
      if (!found) return
      for (const owner of windows()) {
        if (!visible(owner)) continue
        send(owner, EVENTS.summaryChanged, { id, summary: found.summary(id) })
        if (watching.get(owner)?.has(id)) send(owner, EVENTS.overviewChanged, { id, overview: found.overview(id) })
      }
    }
  }
  return views
}

export type MonitorViews = ReturnType<typeof createMonitorViews>

/** ipcMain에 올리는 모양 */
export const monitorChannels = (views: MonitorViews, owner: number) =>
  ({
    [INVOKE.overviewWatch]: (id: unknown) => views.watch(owner, id),
    [INVOKE.overviewUnwatch]: (id: unknown) => views.unwatch(owner, id),
    [INVOKE.overviewSummaries]: () => views.summaries(),
    [INVOKE.monitoringHistory]: (id: unknown, range: unknown) => views.history(id, range)
  }) satisfies Record<string, (...args: never[]) => unknown>

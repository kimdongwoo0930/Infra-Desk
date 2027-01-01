// 모니터링을 화면에 잇는다. 어느 창이 무엇을 보고 있는지 여기서 알고, 가려지거나 접힌 창은 "보고 있다"에서 뺀다.
// 바뀐 서버의 것만, 보이는 창에만 보낸다. monitor가 없으면(기능 꺼짐) 아무것도 하지 않는다. Electron을 가져오지 않는다
import { createAsks, type Asks } from './asks'
import { EVENTS, INVOKE } from '../../shared/bridge/bridge'
import type { HistoryRange, HomeCard, MonitoringHistory, ServerOverview, ServerSummary } from '../../shared/models/overview'
import { secondMs } from '../../shared/config/time'
import { sudoPasswordMaxChars } from '../config/serverFiles'
import { RANGES } from '../monitoring/history/summarize'
import type { Checks } from '../monitoring/checks/checks'
import type { Monitor } from '../monitoring/monitor'
import type { PortsWatch } from '../monitoring/ports/watch'
import type { ProgramsWatch } from '../monitoring/programs/watch'
import { isId } from './validate'

export interface MonitorViewDeps {
  monitor: () => Monitor | undefined
  /** 열린 포트. 개요를 보는 동안만 따로 읽는다 */
  ports?: () => PortsWatch | undefined
  /** 많이 쓰는 프로그램. 모니터링 탭을 보는 동안만 */
  programs?: () => ProgramsWatch | undefined
  /** "확인할 것" */
  checks?: () => Checks | undefined
  servers: () => string[]
  watchingSec: () => number
  /** 열린 창 */
  windows: () => number[]
  /** 창이 화면에 보인다(숨기거나 접지 않았다) */
  visible: (owner: number) => boolean
  send: (owner: number, channel: string, payload: unknown) => void
}

const empty = (): ServerOverview => ({ snapshot: null, lastHour: [], attempts: [] })

export function createMonitorViews({ monitor, ports = () => undefined, programs = () => undefined, checks = () => undefined, servers, watchingSec, windows, visible, send }: MonitorViewDeps) {
  /** 창 → "서버 id 화면" → 구독 수 */
  const watching = new Map<number, Map<string, { id: string; count: number; release: () => void }>>()
  const watched = (owner: number): Set<string> => new Set([...(watching.get(owner)?.values() ?? [])].map((entry) => entry.id))
  /** 홈을 카드로 보고 있는 창 → 구독 수. 읽는 간격은 바꾸지 않는다 */
  const home = new Map<number, number>()
  const known = (id: unknown): id is string => isId(id) && servers().includes(id)

  function overview(found: Monitor, id: string): ServerOverview {
    const base = found.overview(id)
    const list = checks()?.view(id) ?? []
    const snapshot = base.snapshot && { ...base.snapshot, ...ports()?.view(id), ...programs()?.view(id) }
    return { ...base, snapshot, ...(list.length > 0 && { checks: list }) }
  }

  /** 끊긴 서버는 값이 없어도 확인할 것(끊김)은 있을 수 있다 */
  function summary(found: Monitor, id: string): ServerSummary | null {
    const base = found.summary(id)
    const list = checks()?.view(id) ?? []
    return list.length > 0 ? { readAt: 0, ...base, checks: list } : base
  }

  /** tab은 모니터링 탭. 개요와 같은 간격으로 읽고, 열린 포트는 개요만, 많이 쓰는 프로그램은 이 탭만 */
  function watch(owner: number, id: unknown, tab = false): void {
    const found = monitor()
    if (!found || !known(id)) return
    const mine = watching.get(owner) ?? new Map<string, { id: string; count: number; release: () => void }>()
    watching.set(owner, mine)
    const key = `${id} ${tab}`
    const entry = mine.get(key)
    if (entry) entry.count++
    else {
      const release = found.want(id, () => (visible(owner) ? watchingSec() * secondMs : undefined))
      const releaseOwn = (tab ? programs() : ports())?.want(id, () => visible(owner))
      mine.set(key, {
        id,
        count: 1,
        release: () => {
          release()
          releaseOwn?.()
        }
      })
    }
    send(owner, EVENTS.overviewChanged, { id, overview: overview(found, id) })
  }

  function unwatch(owner: number, id: unknown, tab = false): void {
    const mine = watching.get(owner)
    const key = `${String(id)} ${tab}`
    const entry = isId(id) ? mine?.get(key) : undefined
    if (!entry || --entry.count > 0) return
    entry.release()
    mine!.delete(key)
  }

  function summaries(): Record<string, ServerSummary> {
    const found = monitor()
    if (!found) return {}
    return Object.fromEntries(servers().flatMap((id) => {
      const one = summary(found, id)
      return one ? [[id, one]] : []
    }))
  }

  function watchHome(owner: number): Record<string, HomeCard> {
    const found = monitor()
    if (!found) return {}
    home.set(owner, (home.get(owner) ?? 0) + 1)
    return Object.fromEntries(servers().map((id) => [id, found.card(id)]))
  }

  function unwatchHome(owner: number): void {
    const left = (home.get(owner) ?? 0) - 1
    if (left > 0) home.set(owner, left)
    else home.delete(owner)
  }

  const views = {
    watch,
    unwatch,
    summaries,
    watchHome,
    unwatchHome,
    now(id: unknown): ServerOverview {
      const found = monitor()
      return found && known(id) ? overview(found, id) : empty()
    },

    async history(id: unknown, range: unknown): Promise<MonitoringHistory> {
      const found = monitor()
      if (!found || !known(id) || typeof range !== 'string' || !Object.hasOwn(RANGES, range)) return { from: 0, to: 0, stepMs: 0, buckets: [] }
      return found.history(id, range as HistoryRange)
    },

    /** 창이 새로 고쳐지거나 없어졌다 */
    closeOwner(owner: number): void {
      for (const { release } of watching.get(owner)?.values() ?? []) release()
      watching.delete(owner)
      home.delete(owner)
    },

    /** 창을 숨기거나 접었거나 다시 보인다 */
    visibility(owner: number): void {
      const found = monitor()
      if (!found) return
      const shown = visible(owner)
      for (const id of watched(owner)) {
        ports()?.poke(id)
        programs()?.poke(id)
        if (!shown) {
          found.replan(id)
          continue
        }
        send(owner, EVENTS.overviewChanged, { id, overview: overview(found, id) })
        found.poke(id)
      }
      // 가려진 동안 보내지 않은 것
      if (!shown) return
      for (const id of servers()) {
        send(owner, EVENTS.summaryChanged, { id, summary: summary(found, id) })
        if (home.has(owner)) send(owner, EVENTS.cardChanged, { id, card: found.card(id) })
      }
    },

    /** 그 서버의 값이 바뀌었다 */
    changed(id: string): void {
      const found = monitor()
      if (!found) return
      for (const owner of windows()) {
        if (!visible(owner)) continue
        send(owner, EVENTS.summaryChanged, { id, summary: summary(found, id) })
        if (home.has(owner)) send(owner, EVENTS.cardChanged, { id, card: found.card(id) })
        if (watched(owner).has(id)) send(owner, EVENTS.overviewChanged, { id, overview: overview(found, id) })
      }
    }
  }
  return views
}

export type MonitorViews = ReturnType<typeof createMonitorViews>

/** [이름 보기]. 비밀번호의 모양은 파일 쪽(fileHandlers)과 같이 본다 */
export const portChannels = (ports: () => PortsWatch | undefined, known: (id: unknown) => id is string, owner = 0, asks: Asks = createAsks((id) => ports()?.cancel(id))) => {
  const no = { ok: false as const, code: 'failed', message: '할 수 없어요' }
  return {
    [INVOKE.overviewPortNames]: (id: unknown) => (known(id) ? (ports()?.names(id) ?? no) : no),
    // 줄바꿈이 있으면 sudo에는 앞의 것만 가고 남은 것이 다음 입력이 된다
    [INVOKE.overviewPortUnlock]: (id: unknown, password: unknown) =>
      known(id) && typeof password === 'string' && password.length > 0 && password.length <= sudoPasswordMaxChars && !/[\r\n\0]/.test(password)
        ? asks.track(owner, id, () => ports()?.unlock(id, Buffer.from(password, 'utf8')) ?? no)
        : no,
    [INVOKE.overviewPortCancel]: (id: unknown) => void (known(id) && ports()?.cancel(id))
  } satisfies Record<string, (...args: never[]) => unknown>
}

/** ipcMain에 올리는 모양 */
export const monitorChannels = (views: MonitorViews, owner: number) =>
  ({
    [INVOKE.overviewWatch]: (id: unknown) => views.watch(owner, id),
    [INVOKE.overviewUnwatch]: (id: unknown) => views.unwatch(owner, id),
    [INVOKE.monitoringWatch]: (id: unknown) => views.watch(owner, id, true),
    [INVOKE.monitoringUnwatch]: (id: unknown) => views.unwatch(owner, id, true),
    [INVOKE.overviewSummaries]: () => views.summaries(),
    [INVOKE.homeWatch]: () => views.watchHome(owner),
    [INVOKE.homeUnwatch]: () => views.unwatchHome(owner),
    [INVOKE.monitoringHistory]: (id: unknown, range: unknown) => views.history(id, range)
  }) satisfies Record<string, (...args: never[]) => unknown>

// 서버마다 지금 해당하는 것. 읽은 값과 끊김을 받아 두고(메모리에만), 규칙은 rules.ts. Electron을 가져오지 않는다
import type { DiskGrowth, DiskUsage, MetricsReading, ServerCheck } from '../../../shared/models/overview'
import { checkTickMs, dropsCount, dropsShownTimes, dropsWindowMs, iowaitCheckPercent, justDroppedMs, lossCheckPercent, stealCheckPercent, usualEveryMs } from '../../config/monitoring'
import { usageDangerPercent } from '../../../shared/config/usage'
import type { History } from '../history/store'
import type { Clock } from '../monitor'
import { bySeverity, checkKey, diskChecks, diskKeys, NETWORK, over, sharedTrouble, slow, whole, type Found } from './rules'
import { createSeries, mean, median } from './series'
import { usualOf, type Usual } from './usual'

export interface CheckLines {
  cpu: number
  memory: number
  disk: number
}

export interface ChecksOptions {
  /** 저장한 서버 */
  servers: () => string[]
  /** 지금 쥔 조회 연결. 연결이 바뀌면 창을 처음부터 채운다 */
  connection: (id: string) => object | undefined
  lines: () => CheckLines
  history: Pick<History, 'read'>
  /** 그 서버의 목록이 달라졌다 */
  changed: (id: string) => void
  clock?: Clock
}

const METRICS = ['cpu', 'steal', 'iowait', 'memory', 'loss', 'response'] as const
type Metric = (typeof METRICS)[number]

interface Entry {
  link?: object
  series: Record<Metric, ReturnType<typeof createSeries>>
  swap?: number
  disks?: DiskUsage[]
  usual: Usual
  /** 기록을 읽어 usual을 낸 적이 있다 */
  remembered?: true
  /** 기록을 마지막으로 읽은 때(mono) */
  usualAt: number
  /** 켜져 있는 것. key → 줄 */
  on: Map<string, ServerCheck>
  /** 바로 앞의 판단에서 "해당하지 않는다"고 본 것의 key. 판단할 수 없던 것은 넣지 않는다 */
  clear: Set<string>
  /** 앞의 판단에 쓴 선 */
  lines?: CheckLines
  /** 뜻밖에 끊긴 때. 창은 mono로 세고, 화면에는 wall을 적는다 */
  drops: { at: number; wall: number }[]
  /** 화면에 알린 모양 */
  told: string
}

const realClock: Clock = {
  now: Date.now,
  mono: () => performance.now(),
  after: (ms, work) => {
    const timer = setTimeout(work, ms)
    timer.unref()
    return () => clearTimeout(timer)
  }
}

export function createChecks({ servers, connection, lines, history, changed, clock = realClock }: ChecksOptions) {
  const entries = new Map<string, Entry>()
  let cancel: (() => void) | undefined
  let stopped = false

  const series = (): Entry['series'] => Object.fromEntries(METRICS.map((m) => [m, createSeries()])) as Entry['series']

  function entryOf(id: string): Entry {
    let entry = entries.get(id)
    if (!entry) {
      entry = { series: series(), usual: {}, usualAt: -Infinity, on: new Map(), clear: new Set(), drops: [], told: '' }
      entries.set(id, entry)
    }
    const link = connection(id)
    if (link !== entry.link) {
      entry.link = link
      forgetValues(entry)
    }
    return entry
  }

  /** 끊긴 서버는 상태가 말해 준다. 끊김만 남긴다 */
  function forgetValues(entry: Entry): void {
    for (const one of Object.values(entry.series)) one.clear()
    entry.swap = entry.disks = undefined
    for (const [key, check] of entry.on) if (check.kind !== 'drops') entry.on.delete(key)
    entry.clear.clear()
  }

  function judge(entry: Entry): void {
    const now = clock.mono()
    const drawn = lines()
    const { cpu, memory, disk } = drawn
    const found: Found[] = []
    /** 이번에 판단할 수 있었던 것의 key */
    const judged: string[] = []
    // 선이 바뀐 것은 앞의 켜짐에 기대지 않고 다시 본다. 그래서 켜진 것은 그때 나빠진 것이 아니다
    const redrawn = new Set((['cpu', 'memory', 'disk'] as const).filter((kind) => entry.lines && entry.lines[kind] !== drawn[kind]))
    const kindOf = (key: string): string => key.split(' ', 1)[0]!
    const was = (kind: ServerCheck['kind']): boolean => !redrawn.has(kind as 'cpu') && entry.on.has(kind)
    const average = (metric: Metric): number | undefined => {
      const window = entry.series[metric].window(now)
      return window && mean(window)
    }
    const percent = (kind: 'cpu' | 'steal' | 'iowait' | 'memory' | 'loss', line: number, value = average(kind)): void => {
      if (value !== undefined) judged.push(kind)
      if (value !== undefined && over(value, line, was(kind)))
        found.push({
          kind,
          // 재전송은 한 자리 아래까지(버림)
          percent: kind === 'loss' ? Math.floor(value * 10) / 10 : whole(value),
          ...(kind === 'memory' && entry.swap ? { swap: entry.swap } : {}),
          ...(kind === 'memory' && whole(value) >= usageDangerPercent ? { danger: true } : {})
        })
    }
    if (entry.link) {
      percent('cpu', cpu)
      percent('steal', stealCheckPercent)
      percent('iowait', iowaitCheckPercent)
      percent('memory', memory)
      percent('loss', lossCheckPercent)
      const response = entry.series.response.window(now)
      const usualMs = entry.usual.responseMs
      if (response && usualMs !== undefined) {
        judged.push('slow')
        const nowMs = median(response)
        if (slow(nowMs, usualMs, was('slow'))) found.push({ kind: 'slow', usualMs: Math.round(usualMs), nowMs: Math.round(nowMs) })
      }
      if (entry.disks) {
        found.push(...diskChecks(entry.disks, entry.usual.growth, disk, new Set([...entry.on.keys()].filter((key) => !redrawn.has(kindOf(key) as 'disk')))))
        judged.push(...diskKeys(entry.disks, entry.usual.growth))
      }
    }
    entry.drops = entry.drops.filter(({ at }) => at > now - dropsWindowMs)
    // 시계를 되돌렸어도 앞날로 적지 않는다
    if (entry.drops.length >= dropsCount) found.push({ kind: 'drops', count: entry.drops.length, times: entry.drops.slice(-dropsShownTimes).map(({ wall }) => Math.min(wall, clock.now())) })

    const next = new Map<string, ServerCheck>()
    for (const check of found) {
      const key = checkKey(check)
      const before = entry.on.get(key)
      // 켜지는 것을 본 때만 "언제부터"가 있다. 끊김은 끊긴 때를 따로 적어서 없다
      const seen = entry.clear.has(key) && !redrawn.has(check.kind as 'cpu')
      const since = check.kind === 'drops' ? undefined : before ? before.since : seen ? clock.now() : undefined
      // 시계를 되돌렸으면 "언제부터"가 앞날이 되지 않게
      next.set(key, since === undefined ? check : { ...check, since: Math.min(since, clock.now()) })
    }
    entry.on = next
    entry.clear = new Set(judged.filter((key) => !next.has(key)))
    entry.lines = { ...drawn }
  }

  const considered = (): string[] => {
    const since = clock.mono() - justDroppedMs
    return servers().filter((id) => connection(id) !== undefined || (entries.get(id)?.drops.at(-1)?.at ?? -Infinity) > since)
  }
  const isShared = (): boolean => sharedTrouble(considered(), (id) => [...(entries.get(id)?.on.values() ?? [])])

  function view(id: string): ServerCheck[] {
    const entry = entries.get(id)
    if (!entry || entry.on.size === 0) return []
    const shared = isShared()
    return [...entry.on.values()].map((check) => (shared && NETWORK.has(check.kind) ? { ...check, shared: true } : check)).sort(bySeverity)
  }

  /** 켜지고 꺼졌거나 "여러 서버"가 달라진 서버를 알린다. 값만 바뀐 것은 읽은 쪽이 알린다 */
  function tell(): void {
    for (const id of entries.keys()) {
      const entry = entries.get(id)!
      // 끊긴 서버는 값을 읽지 않아서 새로 끊긴 때도 여기서 알린다
      const shape = view(id).map((c) => `${checkKey(c)} ${c.shared ?? ''} ${c.danger ?? ''} ${entry.drops.at(-1)?.at ?? ''}`).join()
      if (shape === entry.told) continue
      entry.told = shape
      changed(id)
    }
  }

  function remember(id: string, entry: Entry): void {
    if (!entry.link || clock.mono() - entry.usualAt < usualEveryMs) return
    entry.usualAt = clock.mono()
    void history
      .read(id, 0)
      .then((found) => {
        if (stopped || entries.get(id) !== entry) return
        entry.usual = usualOf(found)
        entry.remembered = true
        judge(entry)
        tell()
      })
      .catch(() => {})
  }

  function update(id: string): void {
    judge(entryOf(id))
    tell()
  }

  /** 서버 목록이나 연결이 바뀌었다 */
  function sync(): void {
    if (stopped) return
    const known = new Set(servers())
    for (const id of entries.keys()) if (!known.has(id)) entries.delete(id)
    for (const id of known) judge(entryOf(id))
    tell()
  }

  function tick(): void {
    cancel = clock.after(checkTickMs, () => {
      sync()
      tick()
    })
  }
  tick()

  return {
    view,
    sync,

    /** 남은 기록에서 낸 디스크의 빠르기. 아직 내지 않았으면 undefined */
    growth(id: string): { growth?: DiskGrowth } | undefined {
      const entry = entries.get(id)
      return entry?.remembered ? { growth: entry.usual.growth } : undefined
    },

    /** 빠른 읽기 한 번. 읽지 못한 값은 없다 */
    reading(id: string, reading: Pick<MetricsReading, 'cpu' | 'memory' | 'swap' | 'retransPercent' | 'responseMs'>): void {
      const entry = entryOf(id)
      if (!entry.link) return
      const at = clock.mono()
      const { cpu, memory, swap, retransPercent, responseMs } = reading
      const values: Record<Metric, number | undefined> = {
        cpu: cpu?.percent,
        steal: cpu?.steal,
        iowait: cpu?.iowait,
        memory: memory && memory.total > 0 ? (memory.used / memory.total) * 100 : undefined,
        loss: retransPercent,
        response: responseMs
      }
      for (const metric of METRICS) if (values[metric] !== undefined) entry.series[metric].add(at, values[metric])
      if (swap) entry.swap = swap.used
      remember(id, entry)
      update(id)
    },

    disks(id: string, disks: DiskUsage[]): void {
      const entry = entryOf(id)
      if (!entry.link) return
      entry.disks = disks
      remember(id, entry)
      update(id)
    },

    /** 살아 있던 연결이 뜻밖에 끊겼다 */
    dropped(id: string): void {
      const entry = entryOf(id)
      entry.drops.push({ at: clock.mono(), wall: clock.now() })
      update(id)
    },

    /** 접속 정보를 고쳤다. 앞의 것은 다른 곳의 일일 수 있다 */
    reset(id: string): void {
      if (!entries.delete(id)) return
      changed(id)
    },

    /** 잠든다. 잠든 동안과 잇지 않는다 */
    sleep(): void {
      for (const entry of entries.values()) forgetValues(entry)
      tell()
    },

    /** 설정의 선이 바뀌었으면 다시 본다 */
    settingsChanged: sync,

    /** [기록 지우기] 뒤에 */
    cleared(): void {
      for (const entry of entries.values()) {
        entry.usual = {}
        delete entry.remembered
        entry.usualAt = -Infinity
      }
      sync()
    },

    stop(): void {
      stopped = true
      cancel?.()
      entries.clear()
    }
  }
}

export type Checks = ReturnType<typeof createChecks>

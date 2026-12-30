// 서버의 값을 언제 읽고 무엇을 기록할지. 연결된 서버는 간격마다 읽고, 연결이 안 된 서버는 간격마다 까닭을 적는다.
// 간격은 "누가 얼마마다 원하는지"(want) 가운데 가장 짧은 것이고, 아무도 없으면 일반 간격이다. Electron을 가져오지 않는다
import type { ConnectionAttempt, DiskGrowth, DiskUsage, HistoryRange, HomeCard, MetricPoint, MonitoringHistory, ServerOverview, ServerSnapshot, ServerSummary } from '../../shared/models/overview'
import type { ServerInfo, ServerStatus } from '../../shared/models/status'
import { hourMs, minuteMs, secondMs } from '../../shared/config/time'
import { keepLastHour, recordDue } from '../../shared/rules/monitoring'
import { isMacOs } from '../commands/server/mac/facts'
import { diskRecordEveryMs, fastBackoffMaxMs, fastTimeoutsBeforeBackoff, keptMisses, maxGapSec, pairGapMs, slowReadWatchedMs, slowRestAfterCutMs, slowRetryAfterTimeoutMs, wakeReadDelayMs } from '../config/monitoring'
import type { VerifiedConnection } from '../ssh/connection/client'
import { createAverage } from './history/average'
import { sinceMoved, toPoint, type Line } from './history/format'
import type { History } from './history/store'
import { historyView } from './history/view'
import type { FastRead, Reader } from './reader'

export interface Clock {
  /** 벽시계(ms) */
  now: () => number
  /** 되돌아가지 않는 시계(ms) */
  mono: () => number
  after: (ms: number, work: () => void) => () => void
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

export interface MonitorOptions {
  /** 저장한 서버 */
  servers: () => string[]
  /** 지금 쥔 조회 연결 */
  connection: (id: string) => VerifiedConnection | undefined
  status: (id: string) => ServerStatus | undefined
  info: (id: string) => ServerInfo | undefined
  reader: (id: string, connection: VerifiedConnection, mac: boolean) => Pick<Reader, 'fast' | 'slow'>
  settings: () => { normalMin: number; watchingSec: number }
  history: Pick<History, 'append' | 'read' | 'first'>
  /** 앱을 켠 뒤 연결해 본 것. 새것부터 */
  attempts?: (id: string) => ConnectionAttempt[]
  /** 그 서버의 보이는 값이 바뀌었다 */
  changed: (id: string) => void
  /** "확인할 것"이 이미 낸 디스크의 빠르기. 파일을 더 읽지 않는다 */
  growth?: (id: string) => { growth?: DiskGrowth } | undefined
  /** "확인할 것"이 읽은 값을 받는다 */
  observed?: {
    reading: (id: string, reading: FastRead) => void
    disks: (id: string, disks: DiskUsage[]) => void
  }
  clock?: Clock
}

/** 얼마마다 읽어 달라는지(ms). undefined면 지금은 원하지 않는다(가려진 창) */
export type Every = number | (() => number | undefined)

interface Entry {
  connection?: VerifiedConnection
  reader?: Pick<Reader, 'fast' | 'slow'>
  stop: AbortController
  cancel?: () => void
  reading: boolean
  slowing: boolean
  /** 마지막으로 읽기(또는 까닭 적기)를 시작한 때(mono) */
  startedAt: number
  /** 읽기가 걸린 시간만큼 쉬고 다시 읽을 수 있는 때(mono) */
  restUntil: number
  slowAt: number
  /** 다음 읽기는 pairGapMs 뒤에 한 번 더 하는 짝의 둘째 */
  second: boolean
  /** 이 연결의 첫 읽기를 했다 */
  primed: boolean
  snapshot: ServerSnapshot | null
  /** 이어서 실패한 읽기와, 응답 시간을 못 잰 수 */
  misses: number
  rttMisses: number
  unread?: 'timeout' | 'failed'
  /** 시간을 넘긴 수와 디스크를 다시 읽을 수 있는 때(mono). 다시 연결해도 서버의 것은 남아서 서버마다 기억한다 */
  fastTimeouts: number
  slowTimeouts: number
  slowAfter: number
  /** 빠른 읽기가 마지막으로 안 된 때(mono)와, 그때 하던 빠른 읽기의 결과를 보고 셀 느린 읽기의 시간 넘김 */
  fastFailedAt: number
  timeoutHeld: boolean
  /** 마지막 느린 읽기가 안 됐다. disksAt은 쥔 디스크 값을 읽은 때 */
  slowFailed: boolean
  disksAt?: number
  recent: MetricPoint[]
  recordedAt?: number
  disksRecordedAt?: number
  average: ReturnType<typeof createAverage>
}

export function createMonitor({ servers, connection, status, info, reader, settings, history, attempts = () => [], changed, growth, observed, clock = realClock }: MonitorOptions) {
  const entries = new Map<string, Entry>()
  const wants = new Map<string, Set<Every>>()
  let asleep = false
  let stopped = false

  const normalMs = (): number => settings().normalMin * minuteMs

  function wanted(id: string): number | undefined {
    const all = [...(wants.get(id) ?? [])].map((every) => (typeof every === 'function' ? every() : every)).filter((ms) => ms !== undefined)
    return all.length > 0 ? Math.min(...all) : undefined
  }
  const interval = (id: string): number => {
    const base = Math.min(wanted(id) ?? Infinity, normalMs())
    const late = (entries.get(id)?.fastTimeouts ?? 0) - fastTimeoutsBeforeBackoff + 1
    // 답이 늦는 서버는 덜 자주. 원래 간격이 상한보다 길면 그대로
    return late > 0 ? Math.max(base, Math.min(base * 2 ** late, fastBackoffMaxMs)) : base
  }
  const backingOff = (entry: Entry): boolean => entry.fastTimeouts >= fastTimeoutsBeforeBackoff

  function create(id: string): Entry {
    const entry: Entry = { stop: new AbortController(), reading: false, slowing: false, startedAt: -Infinity, restUntil: -Infinity, slowAt: -Infinity, second: false, primed: false, snapshot: null, misses: 0, rttMisses: 0, fastTimeouts: 0, slowTimeouts: 0, slowAfter: -Infinity, fastFailedAt: -Infinity, timeoutHeld: false, slowFailed: false, recent: [], average: createAverage() }
    entries.set(id, entry)
    // 껐다 켜도 작은 그래프가 이어지게
    void history.read(id, clock.now() - hourMs - 2 * normalMs()).then((all) => {
      // 접속하는 곳을 바꾸기 앞의 값은 잇지 않는다
      const { lines } = sinceMoved(all)
      const old = lines.filter((line) => !line.gap && !(entry.recent[0] && line.at >= entry.recent[0].at)).map(toPoint)
      if (entries.get(id) !== entry || old.length === 0) return
      entry.recent = keepLastHour([...old, ...entry.recent], clock.now())
      entry.recordedAt ??= lines.at(-1)!.at
      changed(id)
    })
    return entry
  }

  /** 앞의 읽기를 그만두고 connection에 새로 붙을 준비를 한다. 하던 읽기의 표시도 남기지 않는다 */
  function reset(entry: Entry, to: VerifiedConnection | undefined): void {
    // 읽던 중에 끊겼다. 세지는 않고 다음 연결에서 잠시 쉰다
    if (entry.slowing) rest(entry, slowRestAfterCutMs)
    entry.timeoutHeld = false
    entry.stop.abort()
    entry.stop = new AbortController()
    entry.cancel?.()
    entry.cancel = undefined
    entry.connection = to
    entry.reader = undefined
    entry.reading = entry.slowing = entry.second = entry.primed = false
    entry.startedAt = entry.slowAt = entry.restUntil = -Infinity
    entry.misses = entry.rttMisses = 0
    entry.unread = undefined
  }

  /** 느린 읽기를 ms 동안 쉰다. 앞의 디스크 값은 낡은 것이 된다 */
  function rest(entry: Entry, ms: number): void {
    entry.slowFailed = true
    entry.slowAfter = Math.max(entry.slowAfter, clock.mono() + ms)
  }

  /** 디스크가 매달린 것으로 센다. 두 번이면 앱을 끌 때까지 */
  function countTimeout(entry: Entry): void {
    if (++entry.slowTimeouts > 1) entry.slowAfter = Infinity
  }

  /** 느린 읽기가 시간을 넘겼다. 같은 때의 빠른 읽기도 안 됐으면 네트워크 탓이라 세지 않는다 */
  function timedOut(entry: Entry, began: number): void {
    rest(entry, slowRetryAfterTimeoutMs)
    if (entry.fastFailedAt >= began) return
    // 하고 있는 빠른 읽기가 있으면 그 결과를 보고
    if (entry.reading) entry.timeoutHeld = true
    else countTimeout(entry)
  }

  function attach(id: string, entry: Entry): void {
    const now = connection(id)
    if (now !== entry.connection) reset(entry, now)
  }

  /** 다음 일을 잡는다. 읽는 중이면 끝난 뒤에. 밀린 것을 몰아 하지 않는다 */
  function plan(id: string): void {
    const entry = entries.get(id)
    if (!entry || stopped || asleep || entry.reading) return
    entry.cancel?.()
    entry.cancel = undefined
    let due: number
    if (entry.connection) due = Math.max(entry.second ? entry.startedAt + pairGapMs : entry.startedAt + interval(id), entry.restUntil)
    else {
      if (!gapOf(id)) return
      // 마지막 줄에서 일반 간격 뒤
      const since = entry.recordedAt === undefined ? Infinity : clock.now() - entry.recordedAt
      due = since === Infinity || since < 0 ? -Infinity : clock.mono() + normalMs() - since
    }
    entry.cancel = clock.after(Math.max(0, due - clock.mono()), () => {
      entry.cancel = undefined
      void (entry.connection ? read(id, entry) : note(id, entry))
    })
  }

  function gapOf(id: string): Line['gap'] {
    const found = status(id)
    switch (found?.kind) {
      case 'unreachable':
        return found.reason === 'offline' ? 'offline' : 'down'
      case 'auth-failed':
      case 'input-needed':
      case 'trust-needed':
      case 'key-changed':
        return 'auth'
      case 'tailscale-off':
        return 'tailscale'
      default:
        return undefined
    }
  }

  /** 한 줄을 적을 때가 됐으면 */
  function record(id: string, entry: Entry, gap: Line['gap'], tickMs: number): void {
    const now = clock.now()
    const { normalMin } = settings()
    // 간격을 늘린 동안의 줄은 그만큼을 덮는다. 안 그러면 줄 사이가 "앱 꺼짐"으로 보인다
    const covers = backingOff(entry) ? Math.min(60, Math.max(normalMin, Math.ceil(tickMs / minuteMs))) : normalMin
    if (!recordDue(entry.recordedAt, now, normalMin, tickMs / secondMs)) return
    let line: Line
    if (entry.average.empty || !entry.connection) {
      if (!gap) return
      entry.average.reset()
      line = { at: now, intervalMin: covers, values: {}, gap }
    } else {
      // 간격이 늦어질 수 있어 두 배까지 견준다
      const { values, cpuMax } = entry.average.take(normalMin * 60 * 2)
      // 읽지 못하는 동안의 디스크는 옛 값이라 적지 않는다
      const disks = entry.slowFailed ? undefined : entry.snapshot?.disks
      const root = disks?.find((d) => d.mount === '/')
      if (root) values.disk = (root.used / root.total) * 100
      line = { at: now, intervalMin: covers, values, ...(cpuMax !== undefined && { cpuMax }) }
      const since = entry.disksRecordedAt === undefined ? Infinity : now - entry.disksRecordedAt
      if (disks?.length && (since >= diskRecordEveryMs || since < 0)) {
        line.disks = disks.map((d) => [d.mount, d.used, d.total])
        entry.disksRecordedAt = now
      }
      entry.recent = keepLastHour([...entry.recent.filter((p) => p.at < now), toPoint(line)], now)
    }
    entry.recordedAt = now
    void history.append(id, line)
  }

  /** 연결이 없는 서버: 까닭을 적는다 */
  function note(id: string, entry: Entry): void {
    const gap = gapOf(id)
    if (gap) {
      record(id, entry, gap, normalMs())
      // 적을 때가 아니었으면 곧바로 다시 잡지 않는다
      if (entry.recordedAt === undefined) return
    }
    plan(id)
  }

  function facts(id: string, cores: number | undefined, bootedAt: number | undefined): ServerSnapshot['facts'] {
    const known = info(id)
    const booted = known?.bootedAt ?? bootedAt
    return { ...(known && { os: known.os, arch: known.arch }), ...(cores !== undefined && { cores }), ...(booted !== undefined && { bootedAt: booted }) }
  }

  /** 한 번 못 읽은 것으로는 화면의 값을 비우지 않는다. keptMisses번까지 앞의 것을 둔다 */
  function show(id: string, entry: Entry, got: FastRead): void {
    const before = entry.snapshot
    entry.misses = got.ok ? 0 : entry.misses + 1
    entry.rttMisses = got.responseMs !== undefined ? 0 : entry.rttMisses + 1
    const rtt = got.responseMs ?? (entry.rttMisses <= keptMisses ? before?.responseMs : undefined)
    if (before && !got.ok && entry.misses <= keptMisses) {
      entry.snapshot = { ...before, ...(rtt !== undefined && { responseMs: rtt }) }
      return
    }
    const { cpu, network, memory, swap, diskIo, retransPercent, uptime, cores } = got
    // 이어서 못 읽었으면 지금 값은 비운다. 덜 바뀌는 것(디스크, 사양)은 앞의 것
    entry.snapshot = {
      readAt: got.ok ? got.readAt : (before?.readAt ?? got.readAt),
      facts: { ...before?.facts, ...facts(id, cores, uptime === undefined ? undefined : got.readAt - uptime * secondMs) },
      ...(before?.disks && { disks: before.disks }),
      ...(cpu && { cpuPercent: Math.round(cpu.percent) }),
      ...(cpu?.steal !== undefined && { cpuSteal: cpu.steal }),
      ...(cpu?.iowait !== undefined && { cpuIowait: cpu.iowait }),
      ...(memory && { memory }),
      ...(swap && { swap }),
      ...(network && { network }),
      ...(diskIo && { diskIo }),
      ...(retransPercent !== undefined && { retransPercent }),
      ...(rtt !== undefined && { responseMs: rtt })
    }
  }

  async function read(id: string, entry: Entry): Promise<void> {
    if (!entry.connection) return
    if (!entry.reader) {
      const known = info(id)
      // OS를 모르면(서버 정보를 읽지 못함) 무슨 명령을 보낼지 모른다
      if (!known) {
        entry.startedAt = clock.mono()
        record(id, entry, 'read', interval(id))
        return plan(id)
      }
      entry.reader = reader(id, entry.connection, isMacOs(known.os))
    }
    const { reader: from, stop } = entry
    let every = interval(id)
    entry.reading = true
    entry.startedAt = clock.mono()
    slow(id, entry, every)
    const got = await from.fast(stop.signal).catch(() => undefined)
    // 그사이 연결이 바뀌었거나 그만뒀다
    if (entry.stop !== stop || stop.signal.aborted || entries.get(id) !== entry) return
    entry.reading = false
    // 답이 늦는 서버는 적어도 걸린 시간만큼 쉰다. 틈 없이 이어 읽지 않는다
    entry.restUntil = clock.mono() + (clock.mono() - entry.startedAt)
    if (!got?.ok) entry.fastFailedAt = clock.mono()
    else if (entry.timeoutHeld) countTimeout(entry)
    entry.timeoutHeld = false
    if (got?.timedOut) entry.fastTimeouts++
    else if (got?.ok) entry.fastTimeouts = 0
    every = interval(id)
    // 막 붙었거나 간격이 길면 1초 뒤 한 번 더 읽어야 비율이 나온다
    const pair = !entry.second && (!entry.primed || every > maxGapSec * secondMs)
    entry.second = pair && got?.ok === true
    entry.primed = true
    if (got) {
      const { sample, timedOut: _, ...reading } = got
      // 짝의 첫 읽기에 비율이 없으면 앞의 값을 잠깐 그대로 둔다
      if (!entry.second || !entry.snapshot) show(id, entry, reading)
      if (got.ok) entry.average.add(reading, sample)
      observed?.reading(id, got)
    } else show(id, entry, { ok: false, readAt: clock.now() })
    // 두 번 이어서 못 읽으면 까닭을 보인다
    entry.unread = entry.misses > keptMisses ? (got?.timedOut ? 'timeout' : 'failed') : undefined
    if (!entry.second) record(id, entry, got?.ok ? undefined : 'read', every)
    changed(id)
    plan(id)
  }

  function slow(id: string, entry: Entry, tickMs: number): void {
    const every = wanted(id) === undefined ? normalMs() : slowReadWatchedMs
    if (entry.slowing || !entry.reader || clock.mono() < entry.slowAfter || clock.mono() - entry.slowAt < every - tickMs / 2) return
    const { reader: from, stop } = entry
    entry.slowing = true
    entry.slowAt = clock.mono()
    const began = entry.slowAt
    void from
      .slow(stop.signal)
      .catch(() => undefined)
      .then((disks) => {
        // 연결이 바뀌어 그만둔 것은 reset이 이미 쉬게 했다
        if (entry.stop !== stop || entries.get(id) !== entry) return
        entry.slowing = false
        entry.slowFailed = !Array.isArray(disks)
        if (disks === 'timeout') timedOut(entry, began)
        else if (disks === 'lost') rest(entry, slowRestAfterCutMs)
        // 실패하면 앞의 값을 둔다
        if (Array.isArray(disks)) {
          // 다시 답했으면 매달렸던 것도 풀렸다
          entry.slowTimeouts = 0
          entry.timeoutHeld = false
          entry.disksAt = clock.now()
          entry.snapshot = { readAt: clock.now(), facts: {}, ...entry.snapshot, disks }
          observed?.disks(id, disks)
        }
        if (entry.snapshot) changed(id)
      })
  }

  function forget(id: string): void {
    const entry = entries.get(id)
    if (!entry) return
    entry.stop.abort()
    entry.cancel?.()
    entries.delete(id)
  }

  /** 서버 목록, 연결, 상태, 설정 가운데 무엇이 바뀌었다 */
  function sync(): void {
    if (stopped) return
    const known = new Set(servers())
    for (const id of entries.keys()) if (!known.has(id)) forget(id)
    for (const id of known) {
      const entry = entries.get(id) ?? create(id)
      attach(id, entry)
      if (!asleep) plan(id)
    }
  }

  /** 다시 보이거나 막 보기 시작했다. 읽은 지 1초가 지났으면 바로 */
  function poke(id: string): void {
    const entry = entries.get(id)
    if (!entry?.connection || entry.reading || stopped || asleep || backingOff(entry)) return plan(id)
    entry.cancel?.()
    entry.cancel = clock.after(Math.max(0, Math.max(entry.startedAt + pairGapMs, entry.restUntil) - clock.mono()), () => {
      entry.cancel = undefined
      void read(id, entry)
    })
  }

  function percents({ snapshot, slowFailed }: Entry): Pick<ServerSummary, 'cpuPercent' | 'memoryPercent' | 'diskPercent'> {
    if (!snapshot) return {}
    const { cpuPercent, memory, disks } = snapshot
    const root = slowFailed ? undefined : disks?.find((d) => d.mount === '/')
    return {
      ...(cpuPercent !== undefined && { cpuPercent }),
      ...(memory && memory.total > 0 && { memoryPercent: Math.round((memory.used / memory.total) * 100) }),
      ...(root && root.total > 0 && { diskPercent: Math.round((root.used / root.total) * 100) })
    }
  }

  return {
    sync,
    poke,
    /** 원하는 간격이 달라졌다(창을 가림) */
    replan: plan,

    /** serverId를 everyMs마다 읽어 달라. 돌려준 함수를 부르면 원래대로 */
    want(id: string, every: Every): () => void {
      // 같은 값을 두 번 원해도 따로 센다
      const mine: Every = () => (typeof every === 'function' ? every() : every)
      const set = wants.get(id) ?? new Set()
      wants.set(id, set.add(mine))
      poke(id)
      return () => {
        set.delete(mine)
        plan(id)
      }
    },

    sleep(): void {
      asleep = true
      for (const entry of entries.values()) {
        // 다시 만든다. 잠든 동안과 잇지 않는다
        reset(entry, undefined)
        entry.average.reset()
      }
    },

    /** 연결을 살피는 동안 기다렸다 이어 읽는다 */
    wake(): void {
      if (!asleep || stopped) return
      asleep = false
      for (const [id, entry] of entries) {
        attach(id, entry)
        if (entry.connection) entry.startedAt = clock.mono() + wakeReadDelayMs - interval(id)
        plan(id)
      }
    },

    stop(): void {
      stopped = true
      for (const id of [...entries.keys()]) forget(id)
    },

    /** 접속하는 곳이 바뀌었다. 읽어 둔 값·작은 그래프·평균은 앞 컴퓨터의 것이라 버린다. 다음 sync가 새로 만든다 */
    moved(id: string): void {
      if (!entries.has(id)) return
      forget(id)
      changed(id)
    },

    /** [기록 지우기] 뒤에 */
    cleared(): void {
      for (const [id, entry] of entries) {
        entry.recent = []
        entry.disksRecordedAt = undefined
        changed(id)
      }
    },

    overview(id: string): ServerOverview {
      const entry = entries.get(id)
      const held = entry?.snapshot
      const snapshot = held ? { ...held, ...(entry.disksAt !== undefined && { disksAt: entry.disksAt }), ...(entry.slowFailed && { disksFailed: true as const }) } : null
      return { snapshot, lastHour: entry?.recent ?? [], attempts: attempts(id), ...(entry?.unread && { unread: entry.unread }) }
    },

    card(id: string): HomeCard {
      const entry = entries.get(id)
      if (!entry) return { lastHour: [] }
      const { snapshot, unread, recent } = entry
      const readAt = snapshot?.readAt ?? recent.at(-1)?.at
      return {
        ...(readAt !== undefined && { readAt }),
        ...(snapshot?.facts.bootedAt !== undefined && { bootedAt: snapshot.facts.bootedAt }),
        ...(unread && { unread }),
        ...percents(entry),
        lastHour: recent.map(({ at, cpu, memory, intervalMin }) => ({ at, intervalMin, ...(cpu !== undefined && { cpu }), ...(memory !== undefined && { memory }) }))
      }
    },

    summary(id: string): ServerSummary | null {
      const entry = entries.get(id)
      // 연결이 없으면 옛 값을 지금 값처럼 보이지 않게
      if (!entry?.snapshot || !entry.connection) return null
      return { readAt: entry.snapshot.readAt, ...percents(entry) }
    },

    history: (id: string, range: HistoryRange): Promise<MonitoringHistory> => historyView(history, id, range, clock.now(), growth?.(id))
  }
}

export type Monitor = ReturnType<typeof createMonitor>

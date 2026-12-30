// 많이 쓰는 프로그램을 언제 읽을지. 모니터링 탭을 보고 있는 서버만 읽고 기록하지 않는다. sudo는 쓰지 않는다.
// 빠른·느린 읽기와 따로 돈다. Electron을 가져오지 않는다
import type { ServerSnapshot } from '../../../shared/models/overview'
import type { Server } from '../../../shared/models/server'
import type { ServerInfo } from '../../../shared/models/status'
import { secondMs } from '../../../shared/config/time'
import { macProcessesScript } from '../../commands/monitoring/mac/processes'
import { processInfoScript, processListScript } from '../../commands/monitoring/linux/processes'
import { runScript, type Script } from '../../commands/run'
import { isMacOs } from '../../commands/server/mac/facts'
import { pairGapMs, processesMaxBytes, processesTimeoutMs, slowRetryAfterTimeoutMs } from '../../config/monitoring'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../../ssh/connection/client'
import type { Clock } from '../monitor'
import { identity, measure, programRows, toAsk, unseenShare } from './group'
import { parseLinuxProcesses, parseMacProcesses, parseProcessInfo, type ProcessOwner, type ProcessSample } from './parse'

/** 화면의 값에 얹는 것 */
export type ProgramsView = Pick<ServerSnapshot, 'programs' | 'programsFailed'>

export interface ProgramsWatchOptions {
  server: (id: string) => Server | undefined
  connection: (id: string) => VerifiedConnection | undefined
  info: (id: string) => ServerInfo | undefined
  /** failuresOnly로 감싼 것을 준다 */
  log: Recorder
  changed: (id: string) => void
  /** 읽는 간격(초) */
  everySec: () => number
  clock?: Clock
  /** 시험만: 가짜 /proc와 passwd */
  at?: { proc: string; passwd: string }
}

interface Entry {
  connection?: VerifiedConnection
  stop: AbortController
  cancel?: () => void
  reading: boolean
  startedAt: number
  /** 시간을 넘긴 뒤 다시 해도 되는 때(mono) */
  after: number
  view: ProgramsView
  before?: ProcessSample
  /** "pid 시작" → 계정과 유닛. 이미 아는 것은 다시 묻지 않는다 */
  owners: Map<string, ProcessOwner>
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

export function createProgramsWatch({ server: serverOf, connection, info, log, changed, everySec, clock = realClock, at: fake }: ProgramsWatchOptions) {
  const entries = new Map<string, Entry>()
  /** 서버마다 보고 있다는 것. 부르면 그 창이 지금 보이는지 */
  const wants = new Map<string, Set<() => boolean>>()
  let asleep = false
  let stopped = false

  const seen = (id: string): boolean => [...(wants.get(id) ?? [])].some((visible) => visible())

  /** 읽던 것을 그만두고 다음 연결을 기다린다. 앞의 것과 견주지 않는다 */
  function reset(entry: Entry, to: VerifiedConnection | undefined): void {
    entry.stop.abort()
    entry.stop = new AbortController()
    entry.cancel?.()
    entry.cancel = undefined
    entry.connection = to
    entry.reading = false
    entry.startedAt = -Infinity
    entry.before = undefined
    // 다시 켠 서버는 같은 pid와 시작 시각을 다른 것에 쓸 수 있다
    entry.owners.clear()
  }

  function entryOf(id: string): Entry {
    let entry = entries.get(id)
    if (!entry) {
      entry = { stop: new AbortController(), reading: false, startedAt: -Infinity, after: -Infinity, view: {}, owners: new Map() }
      entries.set(id, entry)
    }
    const now = asleep || !serverOf(id) ? undefined : connection(id)
    if (now !== entry.connection) reset(entry, now)
    return entry
  }

  function plan(id: string, gap?: number): void {
    const entry = entries.get(id)
    if (!entry) return
    entry.cancel?.()
    entry.cancel = undefined
    if (stopped || asleep || entry.reading || !entry.connection || !info(id) || !seen(id)) return
    const due = Math.max(entry.startedAt + (gap ?? everySec() * secondMs), entry.after)
    entry.cancel = clock.after(Math.max(0, due - clock.mono()), () => {
      entry.cancel = undefined
      const { stop } = entry
      entry.reading = true
      entry.startedAt = clock.mono()
      void read(id, entry)
        .catch(() => undefined)
        .then((again) => {
          if (entry.stop !== stop) return
          entry.reading = false
          // 답이 늦는 서버는 적어도 걸린 시간만큼 쉰다. 바쁜 서버를 더 바쁘게 하지 않는다
          entry.after = Math.max(entry.after, clock.mono() + (clock.mono() - entry.startedAt))
          plan(id, again ? pairGapMs : undefined)
        })
    })
  }

  async function run(id: string, entry: Entry, script: Script): Promise<string | undefined> {
    const server = { id, name: serverOf(id)?.name ?? '' }
    const result = await runScript({ connection: entry.connection!, server, log }, script, { signal: entry.stop.signal, timeoutMs: processesTimeoutMs, maxBytes: processesMaxBytes })
    // 서버에 멈춘 것이 남았을 수 있다
    if (!result.ok && result.code === 'timeout') entry.after = clock.mono() + slowRetryAfterTimeoutMs
    return result.ok && result.exit === 0 ? result.stdout : undefined
  }

  /** CPU를 내려면 한 번 더 곧 읽어야 하면 true */
  async function read(id: string, entry: Entry): Promise<boolean> {
    const { stop } = entry
    const gone = (): boolean => entry.stop !== stop || stop.signal.aborted
    const known = info(id)
    if (!known || gone()) return false
    const mac = isMacOs(known.os)
    const stdout = await run(id, entry, mac ? macProcessesScript : processListScript(fake?.proc))
    if (gone()) return false
    const sample = stdout === undefined ? undefined : (mac ? parseMacProcesses : parseLinuxProcesses)(stdout)
    if (!sample) {
      // 앞의 표는 둔다
      entry.view = { ...entry.view, programsFailed: true }
      changed(id)
      return false
    }
    const first = !mac && !entry.before
    // 탭을 다시 열거나 다시 보인 때. CPU를 낼 두 번째 읽기까지 앞의 표를 둔다
    if (first && entry.view.programs) {
      entry.before = sample
      return true
    }
    const processes = measure(sample, entry.before)
    const unseen = unseenShare(sample, entry.before, processes)
    entry.before = mac ? undefined : sample

    if (!mac) {
      const ids = new Set(sample.processes.map(identity))
      for (const key of entry.owners.keys()) if (!ids.has(key)) entry.owners.delete(key)
      // 모르는 것 가운데서 고른다. 많으면 읽을 때마다 조금씩 다 알게 된다
      const unknown = toAsk(processes.filter((p) => !entry.owners.has(identity(p))))
      if (unknown.length > 0) {
        const text = await run(id, entry, processInfoScript(unknown.map((p) => p.pid), fake?.proc, fake?.passwd))
        if (gone()) return false
        const found = text === undefined ? undefined : parseProcessInfo(text)
        // 그사이 끝난 것은 빈 것으로 적어 다시 묻지 않는다
        if (found) for (const p of unknown) entry.owners.set(identity(p), found.get(p.pid) ?? {})
      }
    }
    entry.view = { programs: { rows: programRows(processes, (p) => entry.owners.get(identity(p))), ...(sample.own && { own: true }), ...(sample.capped && { capped: true }), ...(unseen !== undefined && { unseen }) } }
    changed(id)
    return first
  }

  return {
    view: (id: string): ProgramsView | undefined => entries.get(id)?.view,

    /** 모니터링 탭을 열었다. visible은 그 창이 지금 보이는지. 돌려준 함수를 부르면 그만 본다 */
    want(id: string, visible: () => boolean): () => void {
      const mine = () => visible()
      const set = wants.get(id) ?? new Set()
      wants.set(id, set.add(mine))
      const entry = entryOf(id)
      // 한참 전의 것과 견주면 지금의 몫이 아니다
      if (set.size === 1) entry.before = undefined
      plan(id, pairGapMs)
      return () => {
        set.delete(mine)
        plan(id)
      }
    },

    /** 창을 가렸거나 다시 보인다 */
    poke(id: string): void {
      const entry = entries.get(id)
      if (entry && !entry.reading && clock.mono() - entry.startedAt > 2 * everySec() * secondMs) entry.before = undefined
      plan(id, pairGapMs)
    },

    /** 서버 목록, 연결, 서버 정보가 바뀌었다 */
    sync(): void {
      if (stopped) return
      for (const id of new Set([...entries.keys(), ...wants.keys()])) {
        if (!serverOf(id)) {
          const entry = entries.get(id)
          if (entry) reset(entry, undefined)
          entries.delete(id)
          wants.delete(id)
        } else {
          entryOf(id)
          // 이미 잡힌 읽기는 미루지 않는다
          const entry = entries.get(id)!
          if (!entry.cancel) plan(id, pairGapMs)
        }
      }
    },

    sleep(): void {
      asleep = true
      for (const entry of entries.values()) reset(entry, undefined)
    },

    wake(): void {
      if (!asleep || stopped) return
      asleep = false
      for (const id of [...entries.keys()]) {
        entryOf(id)
        plan(id)
      }
    },

    stop(): void {
      stopped = true
      for (const entry of entries.values()) reset(entry, undefined)
      entries.clear()
    }
  }
}

export type ProgramsWatch = ReturnType<typeof createProgramsWatch>

// 시계와 타이머를 손으로 돌리는 시험용 감시. 진짜로 기다리지 않는다
import type { Line } from '../../src/main/monitoring/history/format'
import { createMonitor, type Clock, type MonitorOptions } from '../../src/main/monitoring/monitor'
import type { FastRead } from '../../src/main/monitoring/reader'
import type { DiskUsage } from '../../src/shared/models/overview'
import type { ServerStatus } from '../../src/shared/models/status'
import type { VerifiedConnection } from '../../src/main/ssh/connection/client'

export const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export function fakeClock(start = Date.UTC(2026, 5, 1, 0, 0, 0)) {
  let mono = 0
  let skew = start
  const timers: { due: number; work: () => void; live: boolean }[] = []
  const clock: Clock = {
    now: () => skew + mono,
    mono: () => mono,
    after(ms, work) {
      const timer = { due: mono + ms, work, live: true }
      timers.push(timer)
      return () => void (timer.live = false)
    }
  }
  /** ms만큼 흐르게 한다. 그 안에 온 타이머를 차례로 */
  async function run(ms: number): Promise<void> {
    const until = mono + ms
    await tick()
    for (let turns = 0; turns < 100_000; turns++) {
      const next = timers.filter((t) => t.live && t.due <= until).sort((a, b) => a.due - b.due)[0]
      if (!next) break
      next.live = false
      mono = Math.max(mono, next.due)
      next.work()
      await tick()
    }
    mono = until
    await tick()
  }
  return { clock, run, turn: (ms: number) => void (skew += ms), pending: () => timers.filter((t) => t.live).length }
}

export interface Server {
  connection?: VerifiedConnection
  status?: ServerStatus
}

export function harness(options: { normalMin?: number; watchingSec?: number; ids?: string[]; old?: Line[]; mac?: boolean } = {}) {
  const time = fakeClock()
  const settings = { normalMin: options.normalMin ?? 1, watchingSec: options.watchingSec ?? 5 }
  const ids = [...(options.ids ?? ['a'])]
  const servers = new Map<string, Server>()
  const lines: { id: string; line: Line }[] = []
  /** 읽은 때(초) */
  const reads: number[] = []
  const slows: number[] = []
  const state = {
    /** 빠른 읽기가 걸리는 시간(ms) */
    takes: 0,
    fail: false,
    rtt: 20 as number | undefined,
    cpu: 10,
    disks: [{ mount: '/', used: 50, total: 100 }] as DiskUsage[] | 'timeout' | 'lost' | undefined,
    /** 빠른 읽기가 시간을 넘긴다 */
    hang: false,
    /** 서버가 쌓은 값을 직접 정할 때 */
    sample: undefined as undefined | (() => FastRead['sample']),
    aborted: 0,
    made: 0
  }
  const connect = (id: string): void => {
    servers.set(id, { connection: { id, n: ++state.made } as unknown as VerifiedConnection, status: { kind: 'connected', since: 0 } })
  }
  const down = (id: string, status: ServerStatus): void => void servers.set(id, { status })
  const reader: MonitorOptions['reader'] = () => {
    let first = true
    return {
      fast: (signal) =>
        new Promise((resolve) => {
          reads.push(time.clock.mono() / 1000)
          const answer = (): void => {
            if (signal.aborted) return void state.aborted++
            const rates = !first
            first = false
            resolve(
              state.hang
                ? { ok: false, timedOut: true, readAt: time.clock.now() }
                : state.fail
                ? { ok: false, readAt: time.clock.now() }
                : {
                    ok: true,
                    readAt: time.clock.now(),
                    ...(state.rtt !== undefined && { responseMs: state.rtt }),
                    memory: { used: 1, total: 4 },
                    ...(rates && { cpu: { percent: state.cpu }, network: { rxPerSec: 100, txPerSec: 10 } }),
                    ...(state.sample && { sample: state.sample() })
                  }
            )
          }
          if (state.takes) time.clock.after(state.takes, answer)
          else answer()
        }),
      slow: async () => {
        slows.push(time.clock.mono() / 1000)
        return state.disks
      }
    }
  }
  const changed: string[] = []
  const monitor = createMonitor({
    servers: () => ids,
    connection: (id) => servers.get(id)?.connection,
    status: (id) => servers.get(id)?.status,
    info: () => ({ os: options.mac ? 'macOS 15' : 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    reader,
    settings: () => settings,
    history: {
      append: async (id, line) => void lines.push({ id, line }),
      read: async () => options.old ?? [],
      first: async () => options.old?.[0]?.at
    },
    changed: (id) => void changed.push(id),
    clock: time.clock
  })
  return { ...time, monitor, settings, ids, servers, connect, down, lines, reads, slows, state, changed }
}

// 끊겼는데 줄이 멈추지 않는 드문 증상. 나면 까닭을 가를 수 있게, 멈춤을 기다리다 실패한 자리에 그때의 모습을 적는다.
// 앱 코드는 그대로 두고 시험이 맺는 connect를 감싸서 본다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { keepaliveCountMax } from '../../src/main/config/ssh'
import type { TransfersOptions } from '../../src/main/ssh/transfer/transfers'
import type { Transfer } from '../../src/shared/models/transfer'
import type { slowProxy } from '../helpers/slow-proxy'

type Proxy = Awaited<ReturnType<typeof slowProxy>>

interface Watched {
  lists: (() => Transfer[])[]
  keepaliveSec?: () => number
  proxy?: Proxy
  /** 맺은 연결마다. onClose가 불렸으면 그때 */
  connections: { made: number; closed?: number }[]
}

let watched: Watched = { lists: [], connections: [] }

/** 시험 하나의 시작. 앞 시험의 것은 잊는다 */
export function watch(keepaliveSec: () => number): void {
  watched = { lists: [], connections: [], keepaliveSec }
}
export const watchList = (list: () => Transfer[]): void => void watched.lists.push(list)
export const watchProxy = (proxy: Proxy | undefined): void => void (watched.proxy = proxy)

export const watchConnect =
  (connect: TransfersOptions['connect']): TransfersOptions['connect'] =>
  async (server, signal) => {
    const made = await connect(server, signal)
    if (made.ok) {
      const one: Watched['connections'][number] = { made: performance.now() }
      watched.connections.push(one)
      made.connection.onClose(() => void (one.closed ??= performance.now()))
    }
    return made
  }

/** 앱 쪽에서 프록시로 연 소켓 */
const sockets = (): Socket[] =>
  (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles().filter((handle): handle is Socket => handle instanceof Socket && handle.remotePort === watched.proxy?.port)

/** 커널이 아는 상태. ESTABLISHED면 끊는 신호가 안 온 것이고, 아니면 Node나 ssh2가 못 본 것이다. Recv-Q, Send-Q도 여기에 */
function netstat(port: number | undefined): string {
  if (port === undefined) return '(포트 없음)'
  try {
    const out = execFileSync('netstat', process.platform === 'linux' ? ['-ant'] : ['-an', '-p', 'tcp'], { encoding: 'utf8', timeout: 5000 })
    const mine = new RegExp(`[.:]${port}\\s`)
    return out.split('\n').filter((line) => mine.test(line)).map((line) => line.trim().replace(/\s+/g, ' ')).join(' / ') || '(줄 없음)'
  } catch (error) {
    return `(netstat 실패: ${(error as NodeJS.ErrnoException).code ?? ''})`
  }
}

function snapshot(): string {
  const at = performance.now()
  const ago = (time: number): string => `${((at - time) / 1000).toFixed(1)}초 전`
  const rows = watched.lists.flatMap((list) => list()).map(({ state, bytesDone, bytes, finishing, checking }) => `${state} ${bytesDone}/${bytes}${finishing ? ' finishing' : ''}${checking ? ' checking' : ''}`)
  const links = watched.connections.map(({ made, closed }) => `맺음 ${ago(made)}, onClose ${closed === undefined ? '안 옴' : ago(closed)}`)
  const found = sockets().map((s) => {
    const state = { destroyed: s.destroyed, readableEnded: s.readableEnded, readableFlowing: s.readableFlowing, writableLength: s.writableLength, writableNeedDrain: s.writableNeedDrain, bytesRead: s.bytesRead, bytesWritten: s.bytesWritten }
    return `${JSON.stringify(state)} netstat: ${netstat(s.localPort)}`
  })
  const proxy = watched.proxy ? JSON.stringify(watched.proxy.state()) : '없음'
  return [`줄: ${rows.join(' | ')}`, `연결: ${links.join(' | ')}`, `소켓 ${found.length}개: ${found.join(' | ')}`, `프록시: ${proxy}`].join('\n')
}

/**
 * until과 같이 쓴다. ms 안에 오지 않으면 60초까지 더 지켜보고, 스스로 풀렸는지와 몇 초였는지를 함께 적어 실패한다.
 * 시험의 제한 시간은 이 60초가 들어가게 잡는다
 */
export async function stops(done: () => boolean, label: string, ms = 5000, watchMs = 60_000): Promise<void> {
  const began = performance.now()
  while (performance.now() - began < ms) {
    if (done()) return
    await sleep(10)
  }
  if (done()) return
  const seen = [`[${((performance.now() - began) / 1000).toFixed(1)}초] 살피는 신호 ${watched.keepaliveSec?.()}초 × ${keepaliveCountMax}`, snapshot()]
  // 시험의 제한 시간에 잘려도 남게 바로바로 낸다
  console.error(`멈추지 않음: ${label}\n${seen.join('\n')}`)
  let freed: number | undefined
  let last = ''
  const until = performance.now() + watchMs
  while (performance.now() < until) {
    await sleep(Math.min(1000, watchMs))
    const seconds = ((performance.now() - began) / 1000).toFixed(1)
    // 달라진 것만 적는다. "몇 초 전"은 늘 달라서 견줄 때 뺀다
    const now = snapshot()
    const shape = now.replace(/[0-9.]+초 전/g, '')
    if (shape !== last) {
      seen.push(`[${seconds}초]`, now)
      console.error(`[${seconds}초]\n${now}`)
    }
    last = shape
    if (done()) {
      freed = Number(seconds)
      break
    }
  }
  assert.fail(`기다리던 것이 오지 않았어요: ${label}. ${freed === undefined ? `${Math.round(watchMs / 1000)}초를 더 기다려도 풀리지 않음` : `${freed}초에 스스로 풀림`}\n${seen.join('\n')}`)
}

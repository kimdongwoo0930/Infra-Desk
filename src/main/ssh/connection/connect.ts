// 포트 연결. 주소 찾기가 돌려준 IP로만 연결한다. 여기서 이름을 다시 찾으면 확인한 주소와 달라질 수 있다
import { connect, isIP, type Socket } from 'node:net'
import { isTimeout } from './abort'
import type { Address } from './lookup'
import { connectStaggerMs } from '../../config/ssh'

export type Dial = (address: string, port: number) => Socket

const dialTcp: Dial = (address, port) => connect({ host: address, port })

export interface OpenConnection {
  /** 실제로 붙은 주소 */
  address: string
  /** 그 주소에 연결하는 데 걸린 시간 */
  ms: number
  /**
   * 연 소켓을 넘긴다(ssh2의 sock). 읽지 않고 두었으므로 먼저 온 데이터는 소켓에 남아 있다.
   * 우리 리스너를 떼니 받는 쪽은 바로 자기 것을 붙인다
   */
  release(): Socket
  close(): void
}

/** code는 net의 오류 코드. 시간 초과는 'ETIMEDOUT', 취소는 'CANCELLED' */
export type Connected = { ok: true; connection: OpenConnection } | { ok: false; code: string; address: string }

export interface ConnectOptions {
  signal: AbortSignal
  dial?: Dial
  staggerMs?: number
}

/** 먼저 고른다: 서버가 거절한 것 > 응답 없음 > 가는 길 없음 > 그 밖 */
const TELLING = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']
const rank = (code: string): number => (TELLING.includes(code) ? TELLING.indexOf(code) : TELLING.length)

/** IPv6와 IPv4를 번갈아. 한쪽이 통째로 막혀도 두 번째 시도가 다른 쪽이 된다 */
function interleave(addresses: Address[]): Address[] {
  const first = addresses.filter((a) => a.family === addresses[0]?.family)
  const other = addresses.filter((a) => !first.includes(a))
  return first.flatMap((a, i) => (other[i] ? [a, other[i]!] : [a])).concat(other.slice(first.length))
}

const holding = (socket: Socket, address: string, ms: number): OpenConnection => {
  // 들고 있는 동안 끊겨도 처리하지 않은 오류가 되지 않게
  const guard = (): void => {}
  socket.on('error', guard)
  return {
    address,
    ms,
    release() {
      socket.off('error', guard)
      return socket
    },
    close: () => void socket.destroy()
  }
}

export function connectPort(
  addresses: Address[],
  port: number,
  { signal, dial = dialTcp, staggerMs = connectStaggerMs }: ConnectOptions
): Promise<Connected> {
  const queue = interleave(addresses.filter((a) => isIP(a.address)))
  return new Promise((resolve) => {
    /** 답을 기다리는 시도와 그 주소 */
    const trying = new Map<Socket, string>()
    const failures: { code: string; address: string }[] = []
    let next = 0
    let timer: NodeJS.Timeout | undefined
    let done = false

    const finish = (result: Connected): void => {
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      // 진 시도는 닫는다
      for (const socket of trying.keys()) socket.destroy()
      trying.clear()
      resolve(result)
    }

    const fail = (timedOut?: { code: string; address: string }): void => {
      const all = timedOut ? [...failures, timedOut] : failures
      const [worst] = [...all].sort((a, b) => rank(a.code) - rank(b.code))
      finish({ ok: false, ...(worst ?? { code: 'UNKNOWN', address: queue[0]?.address ?? '' }) })
    }

    function onAbort(): void {
      if (!isTimeout(signal)) return finish({ ok: false, code: 'CANCELLED', address: '' })
      // 응답이 없던 것은 아직 기다리던 주소다. 안내가 그 주소의 종류를 따른다
      const [waiting = queue[0]?.address ?? ''] = trying.values()
      fail({ code: 'ETIMEDOUT', address: waiting })
    }

    const start = (): void => {
      clearTimeout(timer)
      const target = queue[next++]
      if (!target) return
      const began = performance.now()
      const broken = (error: NodeJS.ErrnoException): void => {
        if (done) return
        failures.push({ code: error.code ?? 'UNKNOWN', address: target.address })
        // 거절당하면 기다리지 않고 다음 주소로
        if (next < queue.length) start()
        else if (trying.size === 0) fail()
      }
      let socket: Socket
      try {
        socket = dial(target.address, port)
      } catch (error) {
        return broken(error as NodeJS.ErrnoException)
      }
      trying.set(socket, target.address)
      const onError = (error: NodeJS.ErrnoException): void => {
        trying.delete(socket)
        socket.destroy()
        broken(error)
      }
      // 닫은 뒤에 오는 오류도 여기서 받는다
      socket.on('error', onError)
      socket.once('connect', () => {
        if (done) return void socket.destroy()
        // Nagle을 끈다. 켜 두면 SFTP처럼 작은 요청을 주고받을 때 앞 것의 확인을 기다려서, 리눅스에서는 요청마다 40ms쯤 늦는다.
        // ssh2는 켜 주지 않는다. 넣어 준 dial의 소켓에도 걸리게 여기서 한다
        socket.setNoDelay(true)
        trying.delete(socket)
        socket.off('error', onError)
        const connection = holding(socket, target.address, Math.round(performance.now() - began))
        finish({ ok: true, connection })
      })
      if (next < queue.length) timer = setTimeout(start, staggerMs)
    }

    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    if (queue.length === 0) return fail()
    start()
  })
}

// 사이에 끼어 늦추는 프록시. 127.0.0.1에서만. rate는 올리는 쪽(앱 → 서버)의 속도
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import type { TestContext } from 'node:test'

export interface Slow {
  /** 한쪽으로 늦추는 시간(ms) */
  delayMs?: number
  /** byte/s */
  rate?: number
  /** 받는 쪽(서버 → 앱)의 byte/s */
  downRate?: number
}

export async function slowProxy(t: TestContext, port: number, { delayMs = 0, rate, downRate }: Slow = {}) {
  const open = new Set<Socket>()
  /** 건넨 양 */
  const moved = { up: 0, down: 0 }
  /** 서버의 답만 버린다. 보낸 것은 닿는데 답을 잃는다 */
  let muted = false
  /** 서버의 답을 이만큼 더 늦춘다 */
  let lagged = 0
  const pipe = (from: Socket, to: Socket, way: keyof typeof moved, speed?: number): void => {
    let free = performance.now()
    let last = Promise.resolve()
    let held = 0
    from.on('data', (data: Buffer) => {
      held += data.length
      // 앱 쪽에 쌓이게, 받은 것을 조금만 쥔다
      if (speed && held > 64 * 1024) from.pause()
      const arrived = performance.now()
      free = Math.max(free, arrived) + (speed ? (data.length / speed) * 1000 : 0)
      const due = Math.max(arrived + delayMs + (way === 'down' ? lagged : 0), free)
      last = last.then(
        () =>
          new Promise<void>((done) => {
            const write = (): void => {
              held -= data.length
              if (!to.destroyed && !(muted && way === 'down')) {
                to.write(data)
                moved[way] += data.length
              }
              if (held <= 64 * 1024) from.resume()
              done()
            }
            const wait = due - performance.now()
            if (wait > 1) setTimeout(write, wait)
            else setImmediate(write)
          })
      )
    })
    from.on('error', () => {})
    from.on('close', () => void last.then(() => to.destroy()))
  }
  let accepted = 0
  const front = createServer((near) => {
    accepted++
    const far = connect({ port, host: '127.0.0.1' })
    open.add(near)
    near.on('close', () => open.delete(near))
    pipe(near, far, 'up', rate)
    pipe(far, near, 'down', downRate)
  })
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve))
  /** 마지막 cut()이 부순 수 */
  let broken = 0
  const cut = (): void => {
    broken = open.size
    for (const socket of open) socket.destroy()
  }
  const state = (): { accepted: number; broken: number; open: number } => ({ accepted, broken, open: open.size })
  /** 말없이 죽은 연결. 지금 열린 것은 아무것도 오가지 않고, 새로 거는 것은 통한다 */
  const freeze = (): void => {
    for (const socket of open) {
      socket.unpipe()
      socket.removeAllListeners('data')
      socket.pause()
    }
  }
  t.after(() => {
    cut()
    front.close()
  })
  const mute = (on: boolean): void => void (muted = on)
  const lag = (ms: number): void => void (lagged = ms)
  return { mute, lag, state, port: (front.address() as AddressInfo).port, cut, moved, freeze, accepted: (): number => accepted }
}

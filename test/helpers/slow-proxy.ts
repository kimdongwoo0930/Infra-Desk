// 사이에 끼어 늦추는 프록시. 127.0.0.1에서만. rate는 올리는 쪽(앱 → 서버)의 속도
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import type { TestContext } from 'node:test'

export interface Slow {
  /** 한쪽으로 늦추는 시간(ms) */
  delayMs?: number
  /** byte/s */
  rate?: number
}

export async function slowProxy(t: TestContext, port: number, { delayMs = 0, rate }: Slow = {}) {
  const open = new Set<Socket>()
  const pipe = (from: Socket, to: Socket, speed?: number): void => {
    let free = performance.now()
    let last = Promise.resolve()
    let held = 0
    from.on('data', (data: Buffer) => {
      held += data.length
      // 앱 쪽에 쌓이게, 받은 것을 조금만 쥔다
      if (speed && held > 64 * 1024) from.pause()
      const arrived = performance.now()
      free = Math.max(free, arrived) + (speed ? (data.length / speed) * 1000 : 0)
      const due = Math.max(arrived + delayMs, free)
      last = last.then(
        () =>
          new Promise<void>((done) => {
            const write = (): void => {
              held -= data.length
              if (!to.destroyed) to.write(data)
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
    pipe(near, far, rate)
    pipe(far, near)
  })
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve))
  const cut = (): void => {
    for (const socket of open) socket.destroy()
  }
  t.after(() => {
    cut()
    front.close()
  })
  return { port: (front.address() as AddressInfo).port, cut, accepted: (): number => accepted }
}

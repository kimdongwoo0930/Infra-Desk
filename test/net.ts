// 연결 확인 테스트가 같이 쓰는 것. 이 컴퓨터(127.0.0.1, ::1) 밖으로는 아무것도 보내지 않는다
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import type { TestContext } from 'node:test'
import { timeoutReason } from '../src/main/ssh/abort'
import type { Address } from '../src/main/ssh/lookup'

export const BANNER = 'SSH-2.0-practice\r\n'
export const v4 = (address: string): Address => ({ address, family: 4 })
export const v6 = (address: string): Address => ({ address, family: 6 })
export const live = (): AbortSignal => new AbortController().signal
export const after = (ms: number, reason: DOMException = timeoutReason()): AbortSignal => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(reason), ms).unref()
  return controller.signal
}
export const errorOf = (code: string): Error => Object.assign(new Error('secret-in-error'), { code })

/** 열려 있는 타이머와 TCP 소켓의 수 */
export const handles = (): number =>
  process.getActiveResourcesInfo().filter((r) => r === 'Timeout' || r === 'TCPSocketWrap' || r === 'TCPWrap').length

/** 연결되자마자 SSH 인사말을 보내는 연습용 서버 */
export async function practice(t: TestContext, host = '127.0.0.1') {
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {}).on('close', () => sockets.delete(socket))
    socket.write(BANNER)
  })
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return { port: (server.address() as AddressInfo).port, sockets }
}

/** 지금 아무도 듣지 않는 포트 */
export async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}


export const firstData = (socket: Socket): Promise<string> =>
  new Promise((resolve) => {
    socket.once('data', (data) => resolve(String(data)))
    socket.resume()
  })

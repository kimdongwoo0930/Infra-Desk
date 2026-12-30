// 소켓과 프로그램을 화면의 줄로. 같은 포트를 같은 프로그램이 여러 주소로 연 것(IPv4와 IPv6)은 한 줄
import type { OpenPort } from '../../../shared/models/overview'
import type { Listening, Program } from './socket'

/** 주소의 차례: 밖에서 접속할 수 있는 것 먼저 */
const reach = (address: string): number => (['0.0.0.0', '::', '*'].includes(address) ? 0 : /^(127\.|::1$|::ffff:127\.)/.test(address) ? 2 : 1)

export function rows(sockets: readonly Listening[], program: (socket: Listening) => Program | undefined, users: ReadonlyMap<number, string>): OpenPort[] {
  const found = new Map<string, OpenPort>()
  for (const socket of sockets) {
    const by = program(socket)
    // 이름은 누구나 바꿀 수 있다. uid는 커널이 준 것이라 root의 것만 Docker로 본다
    const docker = by?.name === 'docker-proxy' && socket.uid === 0
    const user = socket.uid === undefined ? undefined : users.get(socket.uid)
    const key = JSON.stringify([socket.port, by?.name, by?.unit, user])
    const row = found.get(key)
    if (!row) {
      found.set(key, {
        port: socket.port,
        process: by?.name ?? null,
        docker,
        addresses: [socket.address],
        ...(by?.unit && !docker && { unit: by.unit }),
        ...(user && { user })
      })
    } else if (!row.addresses.includes(socket.address)) row.addresses.push(socket.address)
  }
  for (const row of found.values()) row.addresses.sort((a, b) => reach(a) - reach(b) || Number(a.includes(':')) - Number(b.includes(':')) || a.localeCompare(b))
  return [...found.values()].sort((a, b) => a.port - b.port || (a.process ?? '').localeCompare(b.process ?? ''))
}

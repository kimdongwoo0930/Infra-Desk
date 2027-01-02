// 끊겼다 돌아온 서버에 바로 다시 붙는지. 진짜 연결 풀, 컨테이너 watch, 다시 붙기와 127.0.0.1의 연습 서버
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createDetached, type Collector, type Job } from '../../src/main/containers/detached'
import type { ComposeRunning, ContainerReader, Place } from '../../src/main/containers/reader'
import { createContainersWatch, type ContainersWatch } from '../../src/main/containers/watch'
import type { VerifiedConnection } from '../../src/main/ssh/connection/client'
import { server, setup, until } from '../helpers/pool'
import { PASSWORD } from '../helpers/ssh-auth'

test('연결이 돌아오면 10초를 기다리지 않고 2초 안에 다시 붙는다', async (t) => {
  const ssh = await server(t)
  let id = ''
  let watch: ContainersWatch | undefined
  /** 끊긴 연결로는 다시 붙지 못한다 */
  const dead = new Set<VerifiedConnection>()
  const attached: number[] = []
  let back: number | undefined
  const sync = (): void => detached.sync()
  const s = setup(t, [ssh.port], {
    connected: () => {
      back ??= dead.size ? performance.now() : undefined
      sync()
    },
    statusesChanged: () => sync(),
    infosChanged: () => sync()
  })
  const detached = createDetached({ watch: () => watch })
  watch = createContainersWatch({
    servers: () => (id ? [id] : []),
    server: (one) => s.data.servers.get(one) ?? undefined,
    connection: (one) => s.pool.connection(one),
    info: (one) => s.pool.infos()[one],
    admin: { touch: () => {} } as never,
    reader: (_server, connection) =>
      ({
        close: () => {},
        release: () => {},
        attach: async () => {
          // 통로를 여는 동안에 다음 소식이 온다
          await sleep(30)
          if (dead.has(connection)) return { state: 'failed' }
          attached.push(performance.now())
          return { state: 'started', done: new Promise(() => {}), place: () => undefined }
        }
      }) as unknown as ContainerReader,
    refreshSec: () => 5,
    normalMin: () => 5,
    changed: () => {}
  })
  t.after(() => watch!.stop())

  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  id = saved.id
  s.pool.start()
  await s.is(id, 'connected')
  await until(() => s.pool.connection(id) !== undefined, '연결')
  // 첫 연결의 지문은 연결보다 늦게 적힌다
  await until(() => s.data.servers.get(id)?.hostKey !== undefined, '지문')

  let drop!: () => void
  const job: Job = { serverId: id, server: watch.serverKey(id)!, into: { lines: [], dropped: 0 }, changed: () => {}, lost: () => {}, finish: () => {} }
  const running = { done: new Promise<undefined>((resolve) => (drop = () => resolve(undefined))), place: () => ({ dir: '/tmp/infradesk-pull.abcd', root: false }) as Place } as unknown as ComposeRunning
  detached.follow('k', job, running, { end: () => {} } as Collector)
  dead.add(s.pool.connection(id)!)
  ssh.sockets.forEach((socket) => socket.destroy())
  drop()

  await until(() => back !== undefined, '다시 연결', 10_000)
  await until(() => attached.length > 0, '다시 붙기', 2000)
  assert.ok(attached[0]! - back! < 2000)
})

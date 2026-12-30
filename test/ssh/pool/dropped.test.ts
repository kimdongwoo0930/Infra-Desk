// "확인할 것"의 끊김: 살아 있던 연결이 뜻밖에 끊긴 것만 센다. 세지 않는 다섯 가지
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { HOST, proxy, server, setup, until, type SetupOptions } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'

async function connected(t: TestContext, options: SetupOptions = {}, host = '127.0.0.1') {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  const dropped: string[] = []
  const changed: string[] = []
  const s = setup(t, [], {
    knownHosts: `[${host}]:${front.port} ${HOST.line}\n`,
    dropped: (id) => dropped.push(id),
    loginChanged: (id) => changed.push(id),
    lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    ...options
  })
  const { id } = await s.save(s.draft(front.port, { host, password: PASSWORD }))
  s.pool.start()
  await s.is(id, 'connected')
  /** 프록시 쪽에서 끊는다 */
  const cut = async (): Promise<void> => {
    const before = ssh.logins()
    for (const socket of front.open) socket.destroy()
    await until(() => s.status(id)?.kind !== 'connected' || ssh.logins() > before, '끊긴 것을 앎')
    await sleep(50)
  }
  return { s, id, front, ssh, dropped, changed, cut }
}

test('서버 쪽에서 끊기면 한 번 센다', async (t) => {
  const { id, dropped, cut } = await connected(t)
  await cut()
  assert.deepEqual(dropped, [id])
})

test('접속 정보를 고쳐 우리가 닫은 연결은 세지 않고, 앞의 것은 버린다고 알린다', async (t) => {
  const { s, id, ssh, dropped, changed } = await connected(t)
  s.pool.edited(id, undefined)
  await until(() => ssh.logins() === 2 && s.status(id)?.kind === 'connected', '다시 연결')
  await sleep(50)
  assert.deepEqual([dropped, changed], [[], [id]])
})

test('서버를 지워서 닫은 것은 세지 않는다', async (t) => {
  const { s, id, dropped } = await connected(t)
  assert.ok((await s.data.servers.remove(id)).ok)
  s.pool.serversChanged()
  await until(() => s.pool.connection(id) === undefined, '닫음')
  await sleep(50)
  assert.deepEqual(dropped, [])
})

test('잠자는 동안 닫은 것과 깨어난 직후에 알게 된 것은 세지 않는다', async (t) => {
  const { s, id, dropped, cut } = await connected(t)
  s.pool.sleep()
  await sleep(100)
  assert.deepEqual(dropped, [])
  s.pool.wake()
  await s.is(id, 'connected')
  await cut()
  assert.deepEqual(dropped, [])
})

test('이 컴퓨터가 오프라인이면 세지 않는다', async (t) => {
  let online = true
  const { dropped, cut } = await connected(t, { isOnline: () => online })
  online = false
  await cut()
  assert.deepEqual(dropped, [])
})

test('네트워크를 옮긴 것은 세지 않는다', async (t) => {
  let network = 'home'
  const { dropped, cut } = await connected(t, { networkKey: () => network })
  network = 'cafe'
  await cut()
  assert.deepEqual(dropped, [])
})

test('Tailscale을 꺼서 끊긴 것은 세지 않고, 켜져 있으면 센다', async (t) => {
  for (const [on, count] of [[false, 0], [true, 1]] as const) {
    let running = true
    const { dropped, cut } = await connected(t, { tailscaleOn: () => running }, 'box.tail1.ts.net')
    running = on
    await cut()
    assert.equal(dropped.length, count)
  }
})

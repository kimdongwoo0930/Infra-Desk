// 터미널이 알게 된 것을 서버 상태가 따라간다. 상태는 pool이 다시 확인해 정하고, 로그인을 거듭하지 않는다
import assert from 'node:assert/strict'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { OTHER } from '../helpers/pool'
import { OWNER, screen, shellServer, type ScreenOptions } from '../helpers/terminal'

/** 같은 주소 뒤의 서버를 바꿔 끼운다. down이면 새 연결을 받자마자 끊는다 */
async function front(t: TestContext, port: number) {
  const state = { port, down: false }
  const sockets = new Set<Socket>()
  const listener = createServer((near) => {
    if (state.down) return void near.destroy()
    const far = connect({ port: state.port, host: '127.0.0.1' })
    sockets.add(near)
    near.on('error', () => {}).on('close', () => (sockets.delete(near), far.destroy()))
    far.on('error', () => {}).on('close', () => near.destroy())
    near.pipe(far).pipe(near)
  })
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    listener.close()
  })
  return { state, sockets, port: (listener.address() as AddressInfo).port }
}

async function wired(t: TestContext, options: ScreenOptions = {}) {
  const ssh = await shellServer(t)
  const way = await front(t, ssh.port)
  const s = screen(t, [way.port], { ...options, looked: (id, failed) => s.pool.lookAgain(id, failed) })
  return { ssh, way, s }
}

async function start(s: ReturnType<typeof screen>, serverId: string) {
  const info = s.terminals.create(OWNER, serverId, 80, 24)!
  return s.terminals.start(OWNER, info.id)
}

test('응답 없던 서버에 터미널이 붙으면 바로 연결됨', async (t) => {
  const { way, s } = await wired(t)
  way.state.down = true
  const server = await s.add(way.port)
  s.pool.start()
  await s.is(server.id, 'unreachable')
  way.state.down = false
  assert.deepEqual(await start(s, server.id), { ok: true, mode: { kind: 'shell', why: 'off' } })
  await s.is(server.id, 'connected')
})

test('터미널이 바뀐 키를 만나면 서버도 지문 바뀜이고, 로그인은 보내지 않는다', async (t) => {
  const { ssh, way, s } = await wired(t)
  const other = await shellServer(t, {}, {}, OTHER)
  const server = await s.add(way.port)
  s.pool.start()
  await s.is(server.id, 'connected')
  way.state.port = other.port
  const result = await start(s, server.id)
  assert.equal(!result.ok && result.reason === 'connect' && result.status?.kind, 'key-changed')
  await s.is(server.id, 'key-changed')
  assert.equal(other.logins(), 0)
  assert.equal(ssh.logins(), 1)
})

test('쥔 연결이 살아 있으면 터미널의 실패로 다시 로그인하지 않는다', async (t) => {
  const { ssh, way, s } = await wired(t)
  const server = await s.add(way.port)
  s.pool.start()
  await s.is(server.id, 'connected')
  way.state.down = true
  for (let i = 0; i < 3; i++) assert.equal((await start(s, server.id)).ok, false)
  await sleep(200)
  assert.equal(s.status(server.id)?.kind, 'connected')
  assert.equal(ssh.logins(), 1)
})

test('거듭 알려도 정한 간격에 한 번만 다시 연결한다', async (t) => {
  const { way, s } = await wired(t, { addressMinMs: 60_000, lostMs: 0 })
  way.state.down = true
  const server = await s.add(way.port)
  s.pool.start()
  await s.is(server.id, 'unreachable')
  way.state.down = false
  let checks = 0
  const seen = (): void => void (checks = s.history.filter((all) => all[server.id]?.kind === 'checking').length)
  seen()
  const before = checks
  s.pool.lookAgain(server.id)
  await s.is(server.id, 'connected')
  // 곧 끊기는 서버: 한 번은 저절로 다시 붙고, 또 끊기면 멈춘다. 알려 줘도 간격 안에는 붙지 않는다
  way.state.down = true
  for (const socket of way.sockets) socket.destroy()
  await s.is(server.id, 'unreachable')
  way.state.down = false
  const scheduled = s.pool.scheduled()
  s.pool.lookAgain(server.id)
  await sleep(200)
  seen()
  assert.equal(s.status(server.id)?.kind, 'unreachable')
  assert.equal(s.pool.scheduled(), scheduled)
  assert.ok(checks > before)
})

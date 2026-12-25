// Tailscale로 가는 서버: 이 컴퓨터의 Tailscale이 꺼져 있으면 "Tailscale 꺼짐"이고, 켜지면 바로 다시 연결한다.
// 진짜 Tailscale은 보지 않는다. 주소 찾기는 늘 127.0.0.1로 답한다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { judge, type Seen } from '../../../src/renderer/src/stores/noticeRules'
import type { ServerStatus } from '../../../src/shared/models/status'
import { closedPort } from '../../helpers/net'
import { HOST, OTHER, proxy, server, setup, until, type SetupOptions } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'

const NAME = 'box.tail1.ts.net'

/** NAME의 서버를 저장한 데까지. 아직 켜지 않았다 */
async function tail(t: TestContext, port: number, options: SetupOptions = {}) {
  const state = { on: true, online: true, lookups: 0 }
  const s = setup(t, [], {
    knownHosts: `[${NAME}]:${port} ${HOST.line}\n`,
    tailscaleOn: () => state.on,
    isOnline: () => state.online,
    lookup: async () => (state.lookups++, [{ address: '127.0.0.1', family: 4 }]),
    pollMs: 20,
    ...options
  })
  const { id } = await s.save(s.draft(port, { host: NAME, password: PASSWORD }))
  const kind = () => s.status(id)?.kind
  /** from부터 화면에 간 종류 */
  const shown = (from = 0) => [...new Set(s.history.slice(from).map((all) => all[id]?.kind))]
  return { s, id, state, kind, shown }
}

test('꺼져 있으면 이름도 찾지 않고 "Tailscale 꺼짐"이고 예약이 없다. 켜지면 바로 연결한다', async (t) => {
  const ssh = await server(t)
  const { s, id, state, kind } = await tail(t, ssh.port, { addressMinMs: 60_000 })
  state.on = false
  s.pool.start()
  await s.is(id, 'tailscale-off')
  await sleep(100)
  assert.deepEqual([state.lookups, ssh.connections.length, s.pool.scheduled()], [0, 0, 0])
  state.on = true
  await s.is(id, 'connected')
  assert.deepEqual([ssh.logins(), kind()], [1, 'connected'])
})

test('켜졌는데 아직 길이 안 열렸으면 "응답 없음"이라 하지 않고 몇 초 뒤 다시', async (t) => {
  const port = await closedPort()
  const { s, id, state, shown } = await tail(t, port)
  state.on = false
  s.pool.start()
  await s.is(id, 'tailscale-off')
  const from = s.history.length
  state.on = true
  await sleep(300)
  const ssh = await server(t, {}, HOST, port)
  await s.is(id, 'connected')
  assert.deepEqual(shown(from), ['checking', 'connected'])
  assert.equal(ssh.logins(), 1)
})

test('연결돼 있다가 끄면 살핀 뒤 바로 "Tailscale 꺼짐". 알림은 없다', async (t) => {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  let network = 'home tail'
  const { s, id, state, kind, shown } = await tail(t, front.port, { networkKey: () => network, addressMinMs: 100, probeMs: 200 })
  s.pool.start()
  await s.is(id, 'connected')
  await sleep(150)
  const from = s.history.length
  state.on = false
  front.freeze()
  network = 'home'
  await s.is(id, 'tailscale-off')
  assert.ok(!shown(from).includes('unreachable'))
  assert.equal(s.pool.scheduled(), 0)
  state.on = true
  network = 'home tail'
  await s.is(id, 'connected')
  assert.equal(kind(), 'connected')

  let seen: Seen = {}
  const told = s.history.flatMap((all) => {
    const status: ServerStatus | undefined = all[id]
    if (!status || status.kind === 'checking') return []
    const verdict = judge(seen, status)
    seen = verdict.seen
    return verdict.tell ? [status.kind] : []
  })
  assert.deepEqual(told, [])
})

test('거듭 끊기던 서버도 Tailscale을 끈 것은 "끊겼다"고 하지 않는다', async (t) => {
  const ssh = await server(t)
  const { s, id, state } = await tail(t, ssh.port, { addressMinMs: 100 })
  s.pool.start()
  await s.is(id, 'connected')
  ssh.connections[0]!.end()
  await until(() => ssh.connections.length === 2 && s.status(id)?.kind === 'connected', '한 번 다시')
  state.on = false
  ssh.connections[1]!.end()
  await s.is(id, 'tailscale-off')
})

test('켜고 끄기를 되풀이하면 서버마다 간격에 한 번. 미룬 것은 간격이 지나면 한다', async (t) => {
  const ssh = await server(t)
  const { s, id, state } = await tail(t, ssh.port, { addressMinMs: 800 })
  state.on = false
  s.pool.start()
  await s.is(id, 'tailscale-off')
  state.on = true
  await s.is(id, 'connected')
  state.on = false
  ssh.connections[0]!.end()
  await s.is(id, 'tailscale-off')
  state.on = true
  await sleep(150)
  assert.equal(s.status(id)?.kind, 'tailscale-off')
  await s.is(id, 'connected')
  assert.equal(ssh.logins(), 2)
})

test('깨어난 뒤 늦게 붙는 동안에는 "꺼짐"이라고 하지 않는다. 그래도 안 켜지면 "꺼짐"', async (t) => {
  const ssh = await server(t)
  const { s, id, state, kind, shown } = await tail(t, ssh.port)
  s.pool.start()
  await s.is(id, 'connected')
  s.pool.sleep()
  state.on = false
  ssh.connections[0]!.end()
  await sleep(100)
  const from = s.history.length
  s.pool.wake()
  await sleep(300)
  assert.equal(kind(), 'checking')
  state.on = true
  await s.is(id, 'connected')
  assert.ok(!shown(from).includes('tailscale-off') && !shown(from).includes('unreachable'))
})

test('깨어난 뒤 20초가 지나도 꺼져 있으면 "Tailscale 꺼짐"', async (t) => {
  const ssh = await server(t)
  const { s, id, state, kind } = await tail(t, ssh.port)
  state.on = false
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const turn = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  s.pool.start()
  await turn()
  assert.equal(kind(), 'tailscale-off')
  s.pool.sleep()
  s.pool.wake()
  await turn()
  for (let second = 3; second <= 18; second += 3) {
    assert.equal(kind(), 'checking', `${second}초`)
    t.mock.timers.tick(3000)
    await turn()
  }
  t.mock.timers.tick(3000)
  await turn()
  assert.equal(kind(), 'tailscale-off')
  assert.equal(s.status(id)?.kind, 'tailscale-off')
})

test('이 컴퓨터의 네트워크가 끊긴 것이 먼저다', async (t) => {
  const ssh = await server(t)
  const { s, id, state } = await tail(t, ssh.port)
  state.on = false
  s.pool.start()
  await s.is(id, 'tailscale-off')
  state.online = false
  await s.is(id, 'unreachable')
  assert.equal((s.status(id) as { reason: string }).reason, 'offline')
})

test('"지문 바뀜"은 Tailscale이 꺼진 채 다시 확인해도 그대로다', async (t) => {
  const other = await server(t, {}, OTHER)
  let network = 'a'
  const { s, id, state, kind } = await tail(t, other.port, { networkKey: () => network, addressMinMs: 50 })
  s.pool.start()
  await s.is(id, 'key-changed')
  state.on = false
  network = 'b'
  await sleep(300)
  assert.equal(kind(), 'key-changed')
})

test('연결 확인도 같은 이유를 말하고 비밀번호를 묻거나 보내지 않는다', async (t) => {
  const ssh = await server(t)
  const { s, id, state } = await tail(t, ssh.port)
  state.on = false
  for (const host of [NAME, '100.101.2.3', 'fd7a:115c:a1e0::1']) {
    const check = s.start(s.draft(ssh.port, { host, name: host, password: PASSWORD }))
    await until(() => s.events.some((c) => c.id === check && c.result === 'failed'), host)
    const last = s.events.filter((c) => c.id === check).at(-1)!
    assert.deepEqual([last.steps[0]!.reason, last.steps[0]!.detail, last.steps.map((x) => x.state).join(' ')], [
      'tailscale-off',
      'Tailscale이 꺼져 있어요',
      'failed skipped skipped skipped skipped'
    ])
  }
  const saved = s.recheck(id)
  await until(() => s.events.some((c) => c.id === saved && c.result === 'failed'), '저장한 서버')
  assert.equal(s.status(id)?.kind, 'tailscale-off')
  assert.deepEqual([state.lookups, ssh.connections.length], [0, 0])
})

test('켜졌는데 서버의 간격 때문에 기다리는 동안은 곧 확인한다고 알린다. 다시 끄면 거둔다', async (t) => {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  let network = 'tail'
  const { s, id, state, kind } = await tail(t, front.port, { networkKey: () => network, addressMinMs: 800, probeMs: 100 })
  const returning = () => {
    const status = s.status(id)
    return status?.kind === 'tailscale-off' && status.returning === true
  }
  const off = async () => {
    state.on = false
    front.freeze()
    network = 'home'
  }
  state.on = false
  s.pool.start()
  await s.is(id, 'tailscale-off')
  state.on = true
  await s.is(id, 'connected')
  // 곧바로 다시 끈다
  await sleep(100)
  await off()
  await until(() => kind() === 'tailscale-off', `꺼짐, 지금 ${kind()}`)
  assert.equal(returning(), false)
  state.on = true
  network = 'tail'
  await until(returning, '곧 확인')
  state.on = false
  await until(() => !returning(), '다시 끔')
  assert.equal(kind(), 'tailscale-off')
  state.on = true
  await until(() => kind() === 'connected', '간격이 지나면 연결', 3000)
})

test('살핀 지 얼마 안 돼 주소가 바뀌었다 돌아와도, 차례가 되면 쥔 연결을 살핀다', async (t) => {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  let network = 'tail'
  const { s, id, state, kind } = await tail(t, front.port, { networkKey: () => network, addressMinMs: 500, probeMs: 100 })
  s.pool.start()
  await s.is(id, 'connected')
  // 한 번 살핀다. 살아 있는 연결은 끊지 않는다
  network = 'home'
  await sleep(100)
  assert.deepEqual([kind(), ssh.connections.length], ['connected', 1])
  // 간격 안에 켰다가 곧바로 끈다. 주소는 살핀 때와 같아진다
  network = 'tail'
  await sleep(60)
  network = 'home'
  state.on = false
  front.freeze()
  await until(() => kind() === 'tailscale-off', `꺼짐, 지금 ${kind()}`, 3000)
})

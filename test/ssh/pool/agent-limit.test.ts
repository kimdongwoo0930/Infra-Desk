// agent의 승인 창이 되풀이해서 뜨지 않게. 가짜 agent가 받은 서명 부탁의 수로 센다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ServerStatus } from '../../../src/shared/models/status'
import { countingAgent } from '../../helpers/fake-agent'
import { server, setup, until, type SetupOptions } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'

const skip = process.platform === 'win32'
const KEY = makeKey()
const auth = { kind: 'agent' } as const

async function world(t: TestContext, count: number, options: SetupOptions = {}) {
  const agent = await countingAgent(t, [KEY])
  const ssh = await server(t, { publicKeys: [KEY] })
  const s = setup(t, [ssh.port], { agentSocket: () => agent.path, ...options })
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push((await s.save(s.draft(ssh.port, { name: `a${i}` }, auth))).id)
  const kinds = () => ids.map((id) => s.status(id)?.kind)
  const all = (kind: ServerStatus['kind']) => until(() => kinds().every((k) => k === kind), `모두 ${kind}, 지금 ${kinds()}`, 15_000)
  const held = (id: string) => until(() => s.status(id)?.kind === 'input-needed', `입력 필요, 지금 ${s.status(id)?.kind}`)
  const connected = (id: string) => s.is(id, 'connected')
  /** 서버 쪽에서 끊는다 */
  const cut = () => ssh.connections.at(-1)!.end()
  return { agent, ssh, s, ids, id: ids[0]!, kinds, all, held, connected, cut }
}

test('깜빡임, 깨어남, 끊김을 섞어도 저절로는 3번까지. 누른 것은 세지 않고 처음부터 다시 센다', { skip }, async (t) => {
  let network = 'a'
  let online = true
  const w = await world(t, 1, { stableMs: 0, networkKey: () => network, isOnline: () => online, addressMinMs: 30, pollMs: 20, probeMs: 100 })
  const { s, id, agent } = w
  const reconnected = async (signs: number) => {
    await until(() => agent.signs === signs, `${signs}번째, 지금 ${agent.signs}`)
    await w.connected(id)
  }
  s.pool.start()
  await reconnected(1)
  w.cut()
  await reconnected(2)
  w.cut()
  await reconnected(3)
  w.cut()
  await w.held(id)
  const stopped = () => s.status(id) as Extract<ServerStatus, { kind: 'input-needed' }>
  // 횟수를 다 쓴 것은 승인을 받지 못한 것과 다르게 말한다
  assert.deepEqual([stopped().need, stopped().limit], ['agent', { signs: 3, minutes: 10 }])
  const logins = w.ssh.logins()
  network = 'b'
  await sleep(80)
  online = false
  await sleep(80)
  online = true
  await sleep(80)
  s.pool.sleep()
  s.pool.wake()
  await sleep(150)
  assert.deepEqual([agent.signs, w.ssh.logins(), s.status(id)?.kind, s.pool.scheduled()], [3, logins, 'input-needed', 0])

  s.pool.recheck(id)
  await reconnected(4)
  for (const signs of [5, 6, 7]) {
    w.cut()
    await reconnected(signs)
  }
  w.cut()
  await w.held(id)
  assert.equal(agent.signs, 7)
})

test('10분이 지난 것은 세지 않는다. 오래 잘 붙어 있다 끊긴 것은 바로 잇는다', { skip }, async (t) => {
  const w = await world(t, 1, { stableMs: 0, agentWindowMs: 200 })
  w.s.pool.start()
  await w.connected(w.id)
  for (let i = 2; i <= 6; i++) {
    await sleep(110)
    w.cut()
    await until(() => w.agent.signs === i, `${i}번째, 지금 ${w.kinds()}`)
    await w.connected(w.id)
  }
})

test('같은 agent의 서버 5대: 부탁은 한 번에 하나, 모두 연결된다', { skip }, async (t) => {
  const w = await world(t, 5)
  w.agent.delayMs = 80
  w.s.pool.start()
  await w.all('connected')
  assert.deepEqual([w.agent.signs, w.agent.mostOpen], [5, 1])
})

test('첫 부탁에 답이 없으면 부탁은 한 번뿐이고 모두 "입력 필요". 하나를 눌러 통과하면 나머지도', { skip }, async (t) => {
  const w = await world(t, 5)
  await w.s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  w.agent.mode = 'stall'
  w.s.pool.start()
  await w.all('input-needed')
  await sleep(100)
  assert.deepEqual([w.agent.signs, w.s.pool.scheduled()], [1, 0])
  w.agent.mode = 'sign'
  w.s.pool.recheck(w.ids[3]!)
  await w.all('connected')
  assert.deepEqual([w.agent.signs, w.agent.mostOpen], [6, 1])
})

test('거절해도 나머지는 창을 더 띄우지 않는다. [연결 확인]으로 통과하면 이어진다', { skip }, async (t) => {
  const w = await world(t, 3)
  w.agent.mode = 'refuse'
  w.s.pool.start()
  await until(() => w.kinds().every((k) => k === 'input-needed' || k === 'auth-failed'), String(w.kinds()))
  assert.equal(w.agent.signs, 1)
  w.agent.mode = 'sign'
  w.s.recheck(w.ids[2]!)
  await w.all('connected')
  assert.equal(w.agent.signs, 4)
})

test('기다리는 동안 다른 방식의 서버는 막히지 않는다. 사용자의 확인은 차례를 같이 선다', { skip }, async (t) => {
  const w = await world(t, 3, { maxConnecting: 2 })
  await w.s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  w.agent.mode = 'stall'
  const other = await w.s.save(w.s.draft(w.ssh.port, { name: 'pw', password: PASSWORD }))
  w.s.pool.start()
  await w.s.is(other.id, 'connected')
  assert.equal(w.agent.signs, 1)
  w.agent.mode = 'sign'
  w.s.recheck(w.ids[1]!)
  // 저절로 한 부탁의 승인 창이 떠 있는 동안에는 하나를 더 띄우지 않는다
  await sleep(300)
  assert.equal(w.agent.signs, 1)
  await until(() => w.agent.signs === 2, '그 시도가 끝난 뒤', 10_000)
  await w.connected(w.ids[1]!)
  assert.equal(w.agent.mostOpen, 1)
})

test('잠들면 기다리던 부탁은 나가지 않는다', { skip }, async (t) => {
  const w = await world(t, 4)
  w.agent.mode = 'stall'
  w.s.pool.start()
  await until(() => w.agent.signs === 1, '첫 부탁')
  await sleep(100)
  w.s.pool.sleep()
  await sleep(200)
  assert.equal(w.agent.signs, 1)
  w.agent.mode = 'sign'
  w.s.pool.wake()
  await w.all('connected')
  assert.equal(w.agent.signs, 5)
})

test('차례를 기다리는 시간은 연결 확인의 제한에 넣지 않는다', { skip }, async (t) => {
  const w = await world(t, 4)
  await w.s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  w.agent.delayMs = 1200
  w.s.pool.start()
  await w.all('connected')
  assert.equal(w.agent.signs, 4)
})

// 키를 받겠다고 하고는 서명이 가기 전에 실패를 보내 다음 키를 또 부탁시키는 서버
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSignLine } from '../../../src/main/ssh/connection/signLine'
import { createAgentGate } from '../../../src/main/ssh/pool/agentGate'
import { countingAgent } from '../../helpers/fake-agent'
import { server, setup, until, WIN } from '../../helpers/pool'
import { makeKey } from '../../helpers/ssh-practice'

const skip = process.platform === 'win32'
const KEYS = Array.from({ length: 4 }, () => makeKey())
const auth = { kind: 'agent' } as const

/** times번까지 서명을 기다리지 않고 거절을 보낸다. cut이 있으면 그 뒤에 끊는다 */
const pushy = (times: number, cut = 0) => ({
  publicKeys: KEYS,
  onConnection: (connection: any) => {
    // ssh2의 안쪽. 정상 서버로는 만들 수 없는 순서다
    const protocol = connection._protocol
    const ok = protocol.authPKOK.bind(protocol)
    let asked = 0
    connection.on('error', () => {})
    protocol.authPKOK = (algorithm: string, key: Buffer) => {
      ok(algorithm, key)
      if (++asked <= times) {
        setTimeout(() => {
          try {
            protocol._authsQueue.unshift('publickey')
            protocol.authFailure(['publickey'], false)
          } catch {
            // 이미 끊겼다
          }
        }, 80)
      } else if (cut) setTimeout(() => connection.end(), cut)
    }
  }
})

const finished = (s: ReturnType<typeof setup>, id: string): boolean => s.events.some((c) => c.id === id && (c.result === 'ok' || c.result === 'failed'))

async function stalledAgent(t: TestContext) {
  const agent = await countingAgent(t, KEYS)
  agent.mode = 'stall'
  return agent
}

test('차례를 기다리던 연결에 두 번 부탁시켜도, 끝난 뒤에 다른 확인이 서명한다', { skip }, async (t) => {
  const agent = await stalledAgent(t)
  const good = await server(t, { publicKeys: KEYS })
  const bad = await server(t, pushy(2, 400))
  const s = setup(t, [good.port, bad.port], { agentSocket: () => agent.path })
  await s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  // 사용자의 확인이 차례를 쥔다
  const first = s.start(s.draft(good.port, { name: 'u', user: 'u' }, auth))
  await until(() => agent.signs === 1, '첫 부탁')
  const saved = await s.save(s.draft(bad.port, { name: 'bad' }, auth))
  s.pool.saved(saved.id, undefined)
  await sleep(1200)
  agent.mode = 'sign'
  s.checks.cancel(WIN, first)
  await sleep(300)
  const next = s.start(s.draft(good.port, { name: 'z', user: 'z' }, auth))
  await until(() => finished(s, next), '새 확인이 끝나지 않았어요', 8000)
  assert.equal(s.events.findLast((c) => c.id === next)?.result, 'ok')
  assert.equal(agent.mostOpen, 1)
})

test('저절로 하는 연결: 서명이 끝나기 전에 또 부탁시켜도 창은 하나', { skip }, async (t) => {
  const agent = await stalledAgent(t)
  const bad = await server(t, pushy(3))
  const s = setup(t, [bad.port], { agentSocket: () => agent.path })
  await s.save(s.draft(bad.port, {}, auth))
  s.pool.start()
  await until(() => agent.signs >= 1, '첫 부탁')
  await sleep(800)
  assert.deepEqual([agent.signs, agent.mostOpen], [1, 1])
})

test('사용자의 확인: 서명이 끝나기 전에 또 부탁시켜도 창은 하나', { skip }, async (t) => {
  const agent = await stalledAgent(t)
  const bad = await server(t, pushy(3))
  const s = setup(t, [bad.port], { agentSocket: () => agent.path })
  await s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  const id = s.start(s.draft(bad.port, {}, auth))
  await until(() => agent.signs >= 1, '첫 부탁')
  await until(() => finished(s, id), '확인의 끝', 8000)
  assert.deepEqual([agent.signs, agent.mostOpen], [1, 1])
})

const hooks = { parked: () => {}, resumed: () => {} }

test('gate: 기다리거나 서명하는 중에 온 부탁은 줄 서지 않고 거절한다', async () => {
  const line = createSignLine()
  const gate = createAgentGate({ max: 3, windowMs: 1000, line })
  let release = (): void => {}
  line.take('a', false, (give) => (release = give))

  const turn = gate.turn('s', hooks)
  const first = turn.ask('a')
  assert.equal(await Promise.race([turn.ask('a'), sleep(50, 'queued')]), false, '기다리는 중')
  release()
  const finish = await first
  assert.ok(finish)
  assert.equal(await turn.ask('a'), false, '서명하는 중')
  finish('signed')
  assert.ok(await turn.ask('a'), '끝난 뒤에 키를 바꿔 부탁하는 것은 된다')
  turn.end(false)

  let free = false
  line.take('a', false, (give) => ((free = true), give()))
  assert.ok(free, '차례가 남지 않는다')
})

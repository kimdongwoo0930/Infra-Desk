// agent의 승인 창과 "지문 바뀜" 경고가 새지 않게: 거절, 같은 agent의 다른 경로, 서명 없는 로그인, 누른 표시
import assert from 'node:assert/strict'
import { symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { countingAgent } from '../../helpers/fake-agent'
import { server, setup, until, WIN } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'

const KEYS = Array.from({ length: 4 }, () => makeKey())
const agentAuth = { kind: 'agent' } as const
const stopped = (kind?: string) => kind === 'input-needed' || kind === 'auth-failed'

test('거절하면 같은 시도에서 다음 키를 부탁하지 않는다. 저절로도, 누른 것도, [연결 확인]도', async (t) => {
  const agent = await countingAgent(t, KEYS)
  agent.mode = 'refuse'
  const ssh = await server(t, { publicKeys: KEYS })
  const s = setup(t, [ssh.port], { agentSocket: () => agent.path })
  const { id } = await s.save(s.draft(ssh.port, {}, agentAuth))
  s.pool.start()
  await until(() => stopped(s.status(id)?.kind), '저절로')
  await sleep(100)
  assert.equal(agent.signs, 1)
  s.pool.recheck(id)
  await until(() => agent.signs === 2 && stopped(s.status(id)?.kind), '누름')
  await sleep(200)
  assert.equal(agent.signs, 2)
  const check = s.recheck(id)
  await until(() => s.events.some((c) => c.id === check && c.result === 'failed'), '확인')
  assert.equal(agent.signs, 3)
})

test('같은 agent를 링크나 다른 모양의 경로로 불러도 승인 창은 하나', async (t) => {
  const agent = await countingAgent(t, [KEYS[0]!])
  agent.mode = 'stall'
  const ssh = await server(t, { publicKeys: [KEYS[0]!] })
  // 같은 agent의 다른 모양. 맥·리눅스는 링크와 `/./`, Windows의 파이프 이름은 `/`와 대소문자를 가리지 않는다
  let others = [agent.path.replaceAll('\\', '/'), agent.path.toUpperCase()]
  if (process.platform !== 'win32') {
    const link = join(tempDir(), 'l.sock')
    symlinkSync(agent.path, link)
    others = [link, `${dirname(agent.path)}/./c.sock`]
  }
  const s = setup(t, [ssh.port], { agentSocket: () => agent.path })
  await s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  const ids: string[] = []
  for (const auth of [agentAuth, ...others.map((identityAgent) => ({ kind: 'agent', identityAgent }) as const)]) {
    ids.push((await s.save(s.draft(ssh.port, { name: `x${ids.length}` }, auth))).id)
  }
  s.pool.start()
  await until(() => ids.every((id) => stopped(s.status(id)?.kind)), String(ids.map((id) => s.status(id)?.kind)), 15_000)
  assert.deepEqual([agent.mostOpen, agent.signs], [1, 1])
})

test('agent가 서명하지 않은 로그인은 막음을 풀지 않는다', async (t) => {
  const agent = await countingAgent(t, [KEYS[0]!])
  agent.mode = 'refuse'
  const ssh = await server(t, { publicKeys: [KEYS[0]!] })
  // 키를 묻지 않고 받아주는 서버
  const open = await server(t, { none: true })
  const s = setup(t, [ssh.port, open.port], { agentSocket: () => agent.path, stableMs: 0 })
  const a = await s.save(s.draft(ssh.port, { name: 'a' }, agentAuth))
  s.pool.start()
  await until(() => stopped(s.status(a.id)?.kind), '거절')
  const b = await s.save(s.draft(open.port, { name: 'b' }, agentAuth))
  s.pool.saved(b.id, undefined)
  await s.is(b.id, 'connected')
  open.connections.at(-1)!.end()
  await until(() => open.logins() === 2, '다시 연결')
  await sleep(300)
  assert.equal(agent.signs, 1)
})

test('누른 표시는 남지 않는다. 눌러 둔 채 잠들었다 깨면 다시 한 번에 하나', async (t) => {
  const agent = await countingAgent(t, [KEYS[0]!])
  agent.mode = 'stall'
  let slow = true
  const ssh = await server(t, { publicKeys: [KEYS[0]!] })
  const other = await server(t, { onNone: () => slow })
  const s = setup(t, [ssh.port, other.port], { agentSocket: () => agent.path, maxConnecting: 2 })
  for (const name of ['p', 'q']) await s.save(s.draft(other.port, { name, password: PASSWORD }))
  s.pool.start()
  await until(() => other.logins() === 2, '두 자리가 참')
  const ids: string[] = []
  for (const name of ['e0', 'e1']) {
    const { id } = await s.save(s.draft(ssh.port, { name }, agentAuth))
    ids.push(id)
    s.pool.saved(id, undefined)
  }
  // 자리를 기다리는 동안 누르고 잠든다
  s.pool.recheck(ids[1]!)
  s.pool.sleep()
  slow = false
  s.pool.wake()
  await until(() => agent.signs >= 1, '첫 부탁')
  await sleep(500)
  assert.equal(agent.mostOpen, 1)
})

test('"지문 바뀜"인 agent 서버는 횟수를 다 썼어도 경고를 둔다', async (t) => {
  const agent = await countingAgent(t, [KEYS[0]!])
  const ssh = await server(t, { publicKeys: [KEYS[0]!] })
  let network = 'a'
  const s = setup(t, [ssh.port], { agentSocket: () => agent.path, stableMs: 0, networkKey: () => network, addressMinMs: 30, pollMs: 20 })
  const { id } = await s.save(s.draft(ssh.port, {}, agentAuth))
  s.pool.start()
  for (let i = 1; i <= 3; i++) {
    await until(() => agent.signs === i, `${i}번째`)
    await s.is(id, 'connected')
    if (i < 3) ssh.connections.at(-1)!.end()
  }
  // 쥔 연결에서 서버가 다른 호스트 키를 내민다
  const inner = ssh.connections.at(-1) as unknown as { _protocol: { _hostKeys: Record<string, unknown> }; rekey(): void }
  inner._protocol._hostKeys['ssh-ed25519'] = ssh2.utils.parseKey(makeKey().private)
  inner.rekey()
  await s.is(id, 'key-changed')
  const logins = ssh.logins()
  network = 'b'
  await sleep(300)
  assert.deepEqual([s.status(id)?.kind, ssh.logins()], ['key-changed', logins])
})

test('사용자의 확인과 저절로 하는 연결이 차례를 같이 선다. 사용자의 것이 먼저다', async (t) => {
  const agent = await countingAgent(t, [KEYS[0]!])
  agent.mode = 'stall'
  const ssh = await server(t, { publicKeys: [KEYS[0]!] })
  const s = setup(t, [ssh.port], { agentSocket: () => agent.path })
  const draft = (name: string) => s.draft(ssh.port, { name, user: name }, agentAuth)
  const first = s.start(draft('a'))
  await until(() => agent.signs === 1, '확인의 서명')
  const b = await s.save(draft('b'))
  s.pool.saved(b.id, undefined)
  await sleep(300)
  const second = s.start(draft('c'))
  await sleep(300)
  assert.deepEqual([agent.signs, agent.mostOpen], [1, 1])

  // 사용자의 것이 먼저 기다린 자동 연결보다 앞이다. 저장하지 않은 c의 확인이 통과한다
  // 서명이 늦게 오게 해서 뒤의 자동 연결이 아직 안 붙은 때를 본다
  agent.mode = 'sign'
  agent.delayMs = 500
  s.checks.cancel(WIN, first)
  await until(() => s.events.some((c) => c.id === second && c.result === 'ok'), '둘째 확인')
  assert.equal(s.status(b.id)?.kind === 'connected', false)
  await s.is(b.id, 'connected')
  assert.equal(agent.mostOpen, 1)
})

test('저절로 하는 전송의 로그인(quietConnect)도 승인되지 않으면 누르기 전까지 더 부탁하지 않는다', async (t) => {
  const agent = await countingAgent(t, KEYS)
  agent.mode = 'refuse'
  const ssh = await server(t, { publicKeys: KEYS })
  const s = setup(t, [ssh.port], { agentSocket: () => agent.path, enabled: false })
  const saved = await s.save(s.draft(ssh.port, {}, agentAuth))
  const login = () => s.pool.quietConnect(s.data.servers.get(saved.id)!, new AbortController().signal)
  assert.equal((await login()).ok, false)
  const asked = agent.signs
  assert.ok(asked >= 1)
  assert.equal((await login()).ok, false)
  assert.equal(agent.signs, asked)
})

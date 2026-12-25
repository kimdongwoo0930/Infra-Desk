// 다시 연결: 간격, 잠자기, 네트워크, 다시 확인, 저절로 되풀이하지 않는 것
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { retryDelayMs } from '../../../src/main/ssh/pool/retry'
import { judge, type Seen } from '../../../src/renderer/src/stores/noticeRules'
import type { ServerStatus } from '../../../src/shared/models/status'
import { fakeAgent } from '../../helpers/fake-agent'
import { closedPort } from '../../helpers/net'
import { HOST, OTHER, proxy, server, setup, until, WIN } from '../../helpers/pool'
import { loginServer, PASSPHRASE, PASSWORD } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'

const MIN = 60_000
type Down = Extract<ServerStatus, { kind: 'unreachable' }>

/** setTimeout과 Date를 가짜로. 네트워크는 진짜라서 setImmediate로 기다린다 */
function fakeClock(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const wait = async (what: () => boolean, label: string): Promise<void> => {
    const began = performance.now()
    while (!what()) {
      if (performance.now() - began > 4000) assert.fail(`기다리던 것이 오지 않았어요: ${label}`)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  /** 진짜 시간으로 잠깐. 오면 안 되는 것이 오지 않는지 볼 때 */
  const idle = async (ms = 80): Promise<void> => {
    const began = performance.now()
    while (performance.now() - began < ms) await new Promise((resolve) => setImmediate(resolve))
  }
  return { tick: (ms: number) => t.mock.timers.tick(ms), wait, idle }
}

test('간격: 1 → 2 → 5 → 5. 설정의 가장 긴 시간을 넘지 않는다', () => {
  const minutes = (max: number) => [0, 1, 2, 3, 4, 5, 6, 7, 20].map((n) => retryDelayMs(n, max) / MIN)
  assert.deepEqual(minutes(5), [1, 2, 5, 5, 5, 5, 5, 5, 5])
  assert.deepEqual(minutes(60), [1, 2, 5, 10, 20, 40, 60, 60, 60])
  assert.deepEqual(minutes(1), [1, 1, 1, 1, 1, 1, 1, 1, 1])
  assert.deepEqual(minutes(3), [1, 2, 3, 3, 3, 3, 3, 3, 3])
})

test('응답 없음이면 간격을 늘리며 다시 연결하고, 연결이 1분 넘게 유지된 뒤에만 처음 간격으로. 설정은 다음 예약부터', async (t) => {
  const port = await closedPort()
  const clock = fakeClock(t)
  const s = setup(t, [port])
  const saved = await s.save(s.draft(port, { password: PASSWORD }))
  const down = () => s.status(saved.id) as Down
  const next = async (minutes: number) => {
    await clock.wait(() => down()?.kind === 'unreachable' && down().nextCheckAt !== undefined, `다음 예약 ${minutes}분`)
    assert.equal(Math.round((down().nextCheckAt! - Date.now()) / MIN), minutes)
    assert.equal(s.pool.scheduled(), 1)
  }
  const pass = async (minutes: number) => {
    clock.tick(minutes * MIN - 1000)
    assert.equal(down().kind, 'unreachable')
    clock.tick(1000)
    assert.equal(down().kind, 'checking')
  }

  s.pool.start()
  await next(1)
  const since = down().since
  assert.deepEqual([down().reason, down().detail], ['refused', `${port}번 포트가 연결을 거부했어요`])
  assert.ok(down().hints.length > 0)
  for (const [wait, then] of [[1, 2], [2, 5], [5, 5]] as const) {
    await pass(wait)
    await next(then)
    assert.equal(down().since, since, '처음 안 된 때 그대로')
  }
  await s.data.settings.update({ servers: { retryMaxMin: 1 } })
  await pass(5)
  await next(1)
  await s.data.settings.update({ servers: { retryMaxMin: 5 } })

  // 서버가 돌아온다. 1분 넘게 있다가 끊기면 처음 간격부터
  const ssh = await server(t, {}, HOST, port)
  await pass(1)
  await clock.wait(() => s.status(saved.id)?.kind === 'connected', '연결')
  assert.equal(s.pool.scheduled(), 0)
  clock.tick(MIN + 1000)
  await ssh.stop()
  // 서버가 끊은 것이라 15초쯤 3초마다 해 본 뒤에 정한다
  for (let i = 0; i < 5; i++) {
    await clock.idle()
    assert.equal(down().kind, 'checking')
    clock.tick(3000)
  }
  await next(1)
})

test('붙자마자 끊는 서버: 간격이 계속 늘어서 5분 동안 로그인은 네 번', async (t) => {
  const ssh = await server(t, { onConnection: (connection) => void connection.on('ready', () => connection.end()) })
  const clock = fakeClock(t)
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  const down = () => s.status(saved.id) as Down
  const dropped = () => clock.wait(() => down()?.kind === 'unreachable' && down().nextCheckAt !== undefined, '끊김')
  s.pool.start()
  await dropped()
  assert.deepEqual([down().reason, down().detail, ssh.logins()], ['dropped', '연결되자마자 서버가 끊어요', 2])
  const at = [1, 3]
  for (let minute = 1; minute <= 5; minute++) {
    clock.tick(MIN)
    if (at.includes(minute)) {
      await clock.wait(() => ssh.logins() === 3 + at.indexOf(minute), `${minute}분`)
      await dropped()
    } else await clock.idle()
  }
  assert.equal(ssh.logins(), 4)
  assert.equal(Math.round((down().nextCheckAt! - Date.now()) / MIN), 3) // 8분에 다음
})

test('응답 없음이 아닌 것은 예약하지 않고, 서버가 센 시도 수가 늘지 않는다', async (t) => {
  const denied = await server(t, { password: 'other' })
  const unknown = await server(t)
  const changed = await server(t)
  const bare = await server(t)
  // 비밀번호를 받은 뒤: 그냥 끊음, 답이 없음
  const cut = await server(t, { onAuth: (_c, connection) => (setImmediate(() => connection.end()), true) })
  const stuck = await server(t, { onAuth: () => true })
  const reset = await server(t, {
    onAuth: (_c, connection) => ((connection as unknown as { _sock: { destroy(): void } })._sock.destroy(), true)
  })
  const clock = fakeClock(t)
  const known = [
    `[127.0.0.1]:${changed.port} ${OTHER.line}`,
    ...[denied, bare, cut, stuck, reset].map((x) => `[127.0.0.1]:${x.port} ${HOST.line}`)
  ]
  const s = setup(t, [], { knownHosts: `${known.join('\n')}\n` })
  const ids: string[] = []
  for (const x of [denied, unknown, changed, cut, stuck, reset]) ids.push((await s.save(s.draft(x.port, { password: PASSWORD }))).id)
  ids.push((await s.save(s.draft(bare.port))).id)
  s.pool.start()
  // 답 없는 것 하나만 남은 뒤에 시간 제한을 넘긴다
  await clock.wait(() => stuck.attempts.some((a) => a.password), '답 없는 서버에 보냄')
  await clock.wait(() => ids.filter((_id, i) => i !== 4).every((id) => s.status(id) && s.status(id)!.kind !== 'checking'), '나머지')
  clock.tick(10_000)
  await clock.wait(() => ids.every((id) => s.status(id) && s.status(id)!.kind !== 'checking'), '모두 정해짐')
  assert.deepEqual(
    ids.map((id) => s.status(id)!.kind),
    ['auth-failed', 'trust-needed', 'key-changed', 'auth-failed', 'auth-failed', 'auth-failed', 'input-needed']
  )
  const why = s.status(ids[0]!) as Extract<ServerStatus, { kind: 'auth-failed' }>
  assert.deepEqual([why.detail, why.passwordRejected], ['비밀번호나 사용자 이름이 맞지 않아요', true])
  const all = [denied, unknown, changed, cut, stuck, reset, bare]
  const counts = () => all.map((x) => [x.logins(), x.attempts.filter((a) => a.password).length])
  const before = counts()
  assert.deepEqual(before, [[1, 1], [0, 0], [0, 0], [1, 1], [1, 1], [1, 1], [1, 0]])
  assert.equal(s.pool.scheduled(), 0)
  clock.tick(120 * MIN)
  await clock.idle()
  assert.deepEqual(counts(), before)
})

test('잠들었다 깨면: 살아 있는 연결은 그대로, 죽은 것은 다시, 응답 없던 것은 바로', async (t) => {
  const alive = await server(t)
  const behind = await server(t)
  const front = await proxy(t, behind.port)
  const later = await closedPort()
  const s = setup(t, [alive.port, front.port, later], { probeMs: 200 })
  const a = await s.save(s.draft(alive.port, { password: PASSWORD }))
  const b = await s.save(s.draft(front.port, { password: PASSWORD }))
  const c = await s.save(s.draft(later, { password: PASSWORD }))
  s.pool.start()
  await s.is(a.id, 'connected')
  await s.is(b.id, 'connected')
  await s.is(c.id, 'unreachable')

  s.pool.sleep()
  assert.equal(s.pool.scheduled(), 0)
  front.freeze()
  const back = await server(t, {}, HOST, later)
  await sleep(50)
  assert.deepEqual([back.logins(), behind.logins()], [0, 1])
  s.pool.wake()
  await s.is(c.id, 'connected')
  await until(() => behind.logins() === 2, '죽은 것은 다시')
  await s.is(b.id, 'connected')
  await sleep(300)
  assert.deepEqual([alive.logins(), alive.sockets.size, s.status(a.id)!.kind], [1, 1, 'connected'])
})

test('깨어난 뒤 20초 동안의 실패는 "응답 없음"으로 바꾸지 않고 몇 초 뒤 다시. 그 안에 되면 그만', async (t) => {
  const back = await server(t)
  const gone = await server(t)
  const clock = fakeClock(t)
  const s = setup(t, [back.port, gone.port])
  const a = await s.save(s.draft(back.port, { password: PASSWORD }))
  const b = await s.save(s.draft(gone.port, { password: PASSWORD }))
  s.pool.start()
  const connected = (id: string) => clock.wait(() => s.status(id)?.kind === 'connected', '연결')
  await connected(a.id)
  await connected(b.id)

  clock.tick(2 * MIN)
  s.pool.sleep()
  await Promise.all([back.stop(), gone.stop()])
  await clock.idle()
  const woke = Date.now()
  const from = s.history.length
  s.pool.wake()
  await clock.wait(() => s.pool.scheduled() === 2, '잠깐 뒤에 다시')
  assert.deepEqual([s.status(a.id)!.kind, s.status(b.id)!.kind], ['checking', 'checking'])

  const again = await server(t, {}, HOST, back.port)
  clock.tick(3000)
  await connected(a.id)
  assert.equal(again.logins(), 1)
  await clock.wait(() => s.pool.scheduled() === 1, '아직 안 됨')
  for (let passed = 6000; passed < 20_000; passed += 3000) {
    clock.tick(3000)
    await clock.wait(() => s.pool.scheduled() === 1, `${passed}ms`)
    assert.equal(s.status(b.id)!.kind, 'checking')
  }
  assert.ok(s.history.slice(from).every((all) => all[a.id]?.kind !== 'unreachable' && all[b.id]?.kind !== 'unreachable'))
  clock.tick(3000)
  await clock.wait(() => s.status(b.id)?.kind === 'unreachable', '20초 뒤')
  const down = s.status(b.id) as Down
  assert.ok(down.since >= woke && down.since < woke + 3000, '처음 안 된 때')
  assert.equal(down.nextCheckAt! - Date.now(), MIN)

  // 이미 "응답 없음"이던 서버는 깨어난 뒤에도 그대로 보인다
  s.pool.sleep()
  s.pool.wake()
  await clock.wait(() => s.pool.scheduled() === 1, '다시 예약')
  assert.equal(s.status(b.id)!.kind, 'unreachable')
})

test('네트워크가 없으면 시도하지 않고 "offline", 돌아오면 바로. 쥔 연결은 닫지 않고 돌아왔을 때 살핀다', async (t) => {
  const held = await server(t)
  const behind = await server(t)
  const front = await proxy(t, behind.port)
  const later = await closedPort()
  let online = true
  const s = setup(t, [held.port, front.port, later], { isOnline: () => online, pollMs: 20, probeMs: 200 })
  const a = await s.save(s.draft(held.port, { password: PASSWORD }))
  const b = await s.save(s.draft(front.port, { password: PASSWORD }))
  const c = await s.save(s.draft(later, { password: PASSWORD }))
  s.pool.start()
  await s.is(a.id, 'connected')
  await s.is(b.id, 'connected')
  await s.is(c.id, 'unreachable')
  const since = (s.status(c.id) as Down).since

  online = false
  front.freeze()
  await until(() => (s.status(c.id) as Down).reason === 'offline', 'offline')
  assert.deepEqual(
    [(s.status(c.id) as Down).detail, (s.status(c.id) as Down).since, (s.status(c.id) as Down).nextCheckAt, s.pool.scheduled()],
    ['이 컴퓨터가 네트워크에 연결돼 있지 않아요', since, undefined, 0]
  )
  await sleep(100)
  assert.deepEqual([s.status(a.id)!.kind, s.status(b.id)!.kind, held.sockets.size], ['connected', 'connected', 1])

  const back = await server(t, {}, HOST, later)
  s.pool.recheck(c.id)
  await sleep(80)
  assert.deepEqual([back.logins(), (s.status(c.id) as Down).reason], [0, 'offline'])

  online = true
  await s.is(c.id, 'connected')
  await until(() => behind.logins() === 2, '죽은 것은 다시')
  await s.is(b.id, 'connected')
  assert.deepEqual([held.logins(), held.sockets.size], [1, 1])
})

test('[다시 확인]: 멈춘 상태에서 묻지 않는 연결 한 번. 하는 중이거나 연결돼 있으면 그대로. 간격은 처음으로 돌리지 않는다', async (t) => {
  let right = false
  let hang = false
  const ssh = await server(t, {
    onNone: () => hang,
    onAuth: (context) => {
      if (!right) return false
      context.accept()
      return true
    },
    password: 'other'
  })
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'auth-failed')
  s.pool.recheck(saved.id)
  s.pool.recheck(saved.id)
  await s.is(saved.id, 'auth-failed')
  await sleep(80)
  assert.equal(ssh.logins(), 2)

  // 사용자의 확인이 도는 동안에는 하지 않는다
  hang = true
  const id = s.recheck(saved.id)
  await until(() => ssh.logins() === 3, '확인')
  s.pool.recheck(saved.id)
  await sleep(80)
  assert.equal(ssh.logins(), 3)
  s.checks.cancel(WIN, id)
  await s.is(saved.id, 'auth-failed')
  assert.equal(s.pool.scheduled(), 0)

  hang = false
  right = true
  s.pool.recheck(saved.id)
  await s.is(saved.id, 'connected')
  s.pool.recheck(saved.id)
  await sleep(80)
  assert.equal(ssh.logins(), 4)

  const port = await closedPort()
  const down = await s.save(s.draft(port, { name: 'down', password: PASSWORD }))
  s.pool.recheck(down.id)
  await s.is(down.id, 'unreachable')
  const first = (s.status(down.id) as Down).nextCheckAt!
  await sleep(30)
  s.pool.recheck(down.id)
  await until(() => (s.status(down.id) as Down).nextCheckAt! > first, '다시 확인')
  assert.ok((s.status(down.id) as Down).nextCheckAt! - Date.now() <= MIN)
  assert.equal(s.pool.scheduled(), 1)

  // 예약이 있는데 사용자의 확인이 겹치면 예약을 거두고, 그만두면 다시 잡는다
  const asking = s.recheck(down.id)
  assert.equal(s.pool.scheduled(), 0)
  s.checks.cancel(WIN, asking)
  assert.deepEqual([s.status(down.id)!.kind, s.pool.scheduled()], ['unreachable', 1])
})

test('삭제, 접속 정보 변경, 앱 끄기 뒤에는 예약이 없다', async (t) => {
  const port = await closedPort()
  let user: string | undefined
  const s = setup(t, [port], {
    wrap: (data) => ({
      ...data,
      servers: {
        ...data.servers,
        list: () => data.servers.list().map((x) => ({ ...x, ...(user && { user }) })),
        get: (id) => {
          const found = data.servers.get(id)
          return found && { ...found, ...(user && { user }) }
        }
      }
    })
  })
  const a = await s.save(s.draft(port, { name: 'a', password: PASSWORD }))
  await s.save(s.draft(port, { name: 'b', password: PASSWORD }))
  s.pool.start()
  await until(() => s.pool.scheduled() === 2, '둘 예약')
  assert.ok((await s.data.servers.remove(a.id)).ok)
  s.checks.serversChanged()
  assert.equal(s.pool.scheduled(), 1)
  user = 'someone-else'
  s.pool.serversChanged()
  assert.equal(s.pool.scheduled(), 0) // 새 정보로 바로 다시 연결하는 중
  await until(() => s.pool.scheduled() === 1, '다시 예약')
  s.pool.closeAll()
  assert.equal(s.pool.scheduled(), 0)
  s.pool.wake()
  s.pool.recheck(a.id)
  assert.equal(s.pool.scheduled(), 0)
})

test('agent가 답하지 않으면 "입력 필요"(agent)이고 저절로 다시 묻지 않는다. 확인에서도 같다', { skip: process.platform === 'win32' }, async (t) => {
  const key = makeKey()
  // 두 경우는 서로 상관없다. 시간 제한(가장 짧게 3초)을 두 번씩 기다리니 같이 돌린다
  const run = async (mode: 'mute' | 'stall-sign'): Promise<void> => {
    const ssh = await loginServer(t, HOST, { publicKeys: [key] })
    const agent = await fakeAgent(t, mode, key)
    const s = setup(t, [ssh.port], { agentSocket: () => agent.path })
    await s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
    const saved = await s.save(s.draft(ssh.port, {}, { kind: 'agent' }))
    s.pool.start()
    await until(() => s.status(saved.id)?.kind === 'input-needed', mode)
    assert.deepEqual([s.status(saved.id), s.pool.scheduled()], [{ kind: 'input-needed', need: 'agent' }, 0])
    const logins = ssh.attempts.length
    await sleep(200)
    assert.equal(ssh.attempts.length, logins)
    const id = s.recheck(saved.id)
    await until(() => s.events.some((c) => c.id === id && c.result === 'failed'), '확인')
    assert.deepEqual(s.status(saved.id), { kind: 'input-needed', need: 'agent' })
  }
  await Promise.all([run('mute'), run('stall-sign')])
})

test('키 암호를 넣으면 같은 키를 기다리던 서버를 이어서 연결한다. 다른 키는 그대로', async (t) => {
  const mine = makeKey()
  const other = makeKey()
  for (const key of [mine, other]) execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', PASSPHRASE, '-f', key.path])
  const servers = []
  for (let i = 0; i < 3; i++) servers.push(await server(t, { publicKeys: [mine, other] }))
  const s = setup(t, servers.map((x) => x.port), {
    // 앱을 다시 켠 것처럼: 추가할 때 기억한 것은 없고, 확인에서 넣은 뒤에만 안다
    wrap: (data) => {
      const known = new Set<string>()
      return {
        ...data,
        secrets: {
          ...data.secrets,
          passphrase: async (id) => (known.has(id) ? data.secrets.passphrase(id) : undefined),
          rememberPassphrase: (id, value, save) => (known.add(id), data.secrets.rememberPassphrase(id, value, save))
        }
      }
    }
  })
  const add = async (name: string, path: string) => {
    const added = await s.data.keys.add({ name, path, passphrase: PASSPHRASE, savePassphrase: false, moveToSsh: false, fixMode: false })
    assert.ok(added.ok, JSON.stringify(added))
    return { kind: 'key', keyId: added.value.id } as const
  }
  const [first, second] = [await add('mine', mine.path), await add('other', other.path)]
  const ids: string[] = []
  for (const [i, auth] of [first, first, second].entries()) ids.push((await s.save(s.draft(servers[i]!.port, {}, auth))).id)
  s.pool.start()
  for (const id of ids) await until(() => s.status(id)?.kind === 'input-needed', '입력 필요', 20_000)

  const check = s.recheck(ids[0]!)
  await until(() => s.events.some((c) => c.id === check && c.result === 'needs-secret'), '물음', 20_000)
  s.checks.answer(WIN, check, PASSPHRASE, false)
  await s.is(ids[0]!, 'connected')
  await s.is(ids[1]!, 'connected')
  await sleep(100)
  assert.deepEqual(s.status(ids[2]!), { kind: 'input-needed', need: 'passphrase' })
  assert.deepEqual(servers.map((x) => x.sockets.size), [1, 1, 0])
})

/** 네트워크를 껐다 켠다. 살피는 간격(20ms)보다 길게 둔다 */
async function blink(set: (online: boolean) => void): Promise<void> {
  set(false)
  await sleep(60)
  set(true)
  await sleep(60)
}

test('네트워크가 깜빡여도 다시 살피는 것은 가장 짧은 간격에 한 번. 미룬 것은 잊지 않는다', async (t) => {
  const ssh = await server(t, { onConnection: (connection) => void connection.on('ready', () => connection.end()) })
  let online = true
  const s = setup(t, [ssh.port], { isOnline: () => online, pollMs: 20, addressMinMs: 1500 })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await until(() => (s.status(saved.id) as Down)?.reason === 'dropped', '끊김')
  assert.equal(ssh.logins(), 2)
  // 처음 돌아온 것은 바로
  await blink((v) => (online = v))
  await until(() => ssh.logins() === 3, '바로')
  for (let i = 0; i < 4; i++) await blink((v) => (online = v))
  assert.equal(ssh.logins(), 3)
  const down = s.status(saved.id) as Down
  assert.deepEqual([down.reason, down.detail, down.returning], ['offline', '네트워크가 방금 다시 연결돼서 잠시 뒤에 확인해요', true])
  assert.ok(down.nextCheckAt! > Date.now() && down.nextCheckAt! < Date.now() + 1500)
  await until(() => ssh.logins() === 4, '미룬 것 한 번')
  await sleep(200)
  assert.equal(ssh.logins(), 4)
})

test('미루는 동안 [다시 확인]과 깨어나기는 바로 한다', async (t) => {
  const ports = [await closedPort(), await closedPort()]
  let online = true
  const s = setup(t, ports, { isOnline: () => online, pollMs: 20, addressMinMs: 60_000 })
  const [a, b] = [await s.save(s.draft(ports[0]!, { password: PASSWORD })), await s.save(s.draft(ports[1]!, { password: PASSWORD }))]
  s.pool.start()
  await s.is(a.id, 'unreachable')
  await s.is(b.id, 'unreachable')
  await blink((v) => (online = v))
  // 돌아온 뒤 유예 동안에는 "네트워크가 없어요"가 남지 않는다
  assert.equal(s.status(a.id)!.kind, 'checking')
  await blink((v) => (online = v))
  assert.deepEqual([(s.status(a.id) as Down).reason, (s.status(b.id) as Down).reason], ['offline', 'offline'])
  await server(t, {}, HOST, ports[0])
  s.pool.recheck(a.id)
  await s.is(a.id, 'connected')
  assert.equal((s.status(b.id) as Down).reason, 'offline')
  await server(t, {}, HOST, ports[1])
  s.pool.sleep()
  s.pool.wake()
  await s.is(b.id, 'connected')
})

/** 1분 넘게 붙어 있던 서버를 끊는다 */
async function longUp(t: TestContext) {
  const port = await closedPort()
  const ssh = await server(t, {}, HOST, port)
  const clock = fakeClock(t)
  const s = setup(t, [port])
  const saved = await s.save(s.draft(port, { password: PASSWORD }))
  s.pool.start()
  await clock.wait(() => s.status(saved.id)?.kind === 'connected', '연결')
  clock.tick(2 * MIN)
  const from = s.history.length
  /** 서버가 끊은 뒤에 보인 상태 */
  const shown = (): string[] => [...new Set(s.history.slice(from).map((all) => all[saved.id]!.kind))]
  /** ms 동안 3초씩 흘린다 */
  const pass = async (ms: number): Promise<void> => {
    for (let gone = 0; gone < ms; gone += 3000) {
      await clock.idle()
      clock.tick(3000)
    }
    await clock.idle()
  }
  return { s, ssh, port, clock, id: saved.id, shown, pass }
}

test('붙어 있던 서버가 끊기고 몇 초 뒤 돌아오면 "응답 없음"이 되지 않는다', async (t) => {
  const { s, ssh, port, clock, id, shown, pass } = await longUp(t)
  await ssh.stop()
  await pass(6000)
  assert.equal(s.status(id)?.kind, 'checking')
  const back = await server(t, {}, HOST, port)
  await pass(3000)
  await clock.wait(() => s.status(id)?.kind === 'connected', '다시 연결')
  assert.deepEqual(shown(), ['checking', 'connected'])
  assert.equal(back.logins(), 1)
})

test('15초쯤 지나도 안 돌아오면 끊긴 때부터 "응답 없음"', async (t) => {
  const { s, ssh, id, shown, pass } = await longUp(t)
  const at = Date.now()
  await ssh.stop()
  await pass(12_000)
  assert.deepEqual(shown(), ['checking'])
  await pass(9000)
  const down = s.status(id) as Down
  assert.deepEqual([down.kind, down.reason, down.since], ['unreachable', 'refused', at])
})

test('로그인까지 한 뒤의 실패는 거듭하지 않는다', async (t) => {
  const { s, ssh, port, id, pass } = await longUp(t)
  await ssh.stop()
  const changed = await server(t, { password: 'changed' }, HOST, port)
  await pass(15_000)
  assert.equal(s.status(id)?.kind, 'auth-failed')
  assert.equal(changed.logins(), 1)
})

test('신호에 답이 없어서 끊긴 것은 유예 없이 "응답 없음"', async (t) => {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  const s = setup(t, [front.port], { keepalive: { intervalMs: 100, countMax: 1 }, stableMs: 50 })
  const saved = await s.save(s.draft(front.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await sleep(100)
  front.freeze()
  front.shut()
  // 유예가 있으면 15초 동안 "확인 중"이다
  await s.is(saved.id, 'unreachable')
})

test('붙어 있다가 짧은 사이에 두 번 끊기면 "연결되자마자"라고 하지 않고, 다시 해 본 진짜 이유로 바뀐다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port], { quickDropMs: 100 })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await sleep(200)
  ssh.connections[0]!.end()
  await until(() => ssh.connections.length === 2 && s.status(saved.id)?.kind === 'connected', '한 번 다시')
  await sleep(200)
  ssh.connections[1]!.end()
  await s.is(saved.id, 'unreachable')
  const down = s.status(saved.id) as Down
  assert.deepEqual(
    [down.reason, down.detail, down.hints],
    ['dropped', '짧은 사이에 두 번 끊겼어요', ['네트워크가 불안정하거나 서버가 다시 시작하는 중일 수 있어요']]
  )
  await ssh.stop()
  s.pool.recheck(saved.id)
  await until(() => (s.status(saved.id) as Down)?.reason === 'refused', '진짜 이유')
  assert.equal((s.status(saved.id) as Down).since, down.since)
})

test('붙자마자 30초 만에 끊는 서버: 5분 30초 동안 "다시 연결됐어요" 없이 "응답 없음"만이고 "부터"는 처음 때. 1분을 넘기면 돌아왔다고 한다', async (t) => {
  const ssh = await server(t)
  const clock = fakeClock(t)
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  const now = () => s.status(saved.id)
  let read = 0
  let seen: Seen = {}
  const told: string[] = []
  /** 화면이 받은 상태를 알림 규칙에 차례로 넣는다 */
  const notices = (): string[] => {
    for (const all of s.history.slice(read)) {
      const status = all[saved.id]
      if (!status || status.kind === 'checking') continue
      const verdict = judge(seen, status)
      seen = verdict.seen
      if (verdict.tell) told.push(status.kind)
    }
    read = s.history.length
    return told
  }
  const up = () => clock.wait(() => now()?.kind === 'connected', '연결')
  s.pool.start()
  const began = Date.now()
  await up()
  const since = new Set<number>()
  while (Date.now() - began < 5.5 * MIN) {
    const status = now()!
    if (status.kind === 'connected') {
      const count = ssh.connections.length
      clock.tick(30_000)
      ssh.connections.at(-1)!.end()
      await clock.wait(() => (ssh.connections.length > count && now()?.kind === 'connected') || now()?.kind === 'unreachable', '끊김')
    } else {
      const down = status as Down
      since.add(down.since)
      clock.tick(down.nextCheckAt! - Date.now())
      await up()
    }
  }
  // 붙은 동안 알림을 거두고 또 끊기면 다시 띄운다 (같은 자리라 화면에는 하나)
  const flapping = notices().length
  assert.ok(flapping >= 1 && notices().every((kind) => kind === 'unreachable'), notices().join())
  assert.equal(since.size, 1)
  // 이번에는 끊지 않는다
  if (now()!.kind !== 'connected') {
    clock.tick((now() as Down).nextCheckAt! - Date.now())
    await up()
  }
  assert.equal((now() as { unsteady?: true }).unsteady, true)
  clock.tick(MIN)
  await clock.wait(() => !(now() as { unsteady?: true }).unsteady, '오래 붙어 있음')
  assert.deepEqual(notices().slice(flapping).filter((kind) => kind === 'connected'), ['connected'])
  assert.equal(notices().at(-1), 'connected')
})

/** 네트워크가 꺼진 것을 pool이 알 때까지 */
const noticed = (): Promise<void> => sleep(60)

test('꺼진 채 잠들었다가 켜진 채 깨어나면 방금 살폈어도 바로 연결한다', async (t) => {
  const port = await closedPort()
  let online = true
  const s = setup(t, [port], { isOnline: () => online, pollMs: 20, addressMinMs: 60_000 })
  const saved = await s.save(s.draft(port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'unreachable')
  await blink((v) => (online = v))
  online = false
  await noticed()
  s.pool.sleep()
  await server(t, {}, HOST, port)
  online = true
  s.pool.wake()
  await s.is(saved.id, 'connected')
})

test('깨어난 직후의 깜빡임 한 번은 미루지 않고, 그 뒤는 미룬다. 잠자기를 되풀이해도 깨어날 때마다 로그인은 두 번까지', async (t) => {
  const ssh = await server(t, { onConnection: (connection) => void connection.on('ready', () => connection.end()) })
  let online = true
  const s = setup(t, [ssh.port], { isOnline: () => online, pollMs: 20, addressMinMs: 60_000 })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await until(() => (s.status(saved.id) as Down)?.reason === 'dropped', '끊김')
  for (let round = 0; round < 3; round++) {
    const before = ssh.logins()
    s.pool.sleep()
    s.pool.wake()
    await until(() => ssh.logins() === before + 1, `깨어남 ${round}`)
    await sleep(60)
    await blink((v) => (online = v))
    await until(() => ssh.logins() === before + 2, `직후의 깜빡임 ${round}`)
    for (let i = 0; i < 3; i++) await blink((v) => (online = v))
    assert.equal(ssh.logins(), before + 2)
    assert.equal((s.status(saved.id) as Down).reason, 'offline')
  }
})

test('꺼진 채 깨어난 뒤 처음 켜지면 바로 연결한다', async (t) => {
  const port = await closedPort()
  let online = true
  const s = setup(t, [port], { isOnline: () => online, pollMs: 20, addressMinMs: 60_000 })
  const saved = await s.save(s.draft(port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'unreachable')
  await blink((v) => (online = v))
  s.pool.sleep()
  online = false
  s.pool.wake()
  await server(t, {}, HOST, port)
  online = true
  await s.is(saved.id, 'connected')
})

/** 네트워크가 두 번 깜빡여 다시 살피기를 미뤄 둔 때에 [다시 확인]을 누른다. 로그인은 답이 늦다 */
async function pressedWhileDeferred(t: TestContext, moved: boolean) {
  const port = await closedPort()
  let online = true
  let network = 'home'
  const s = setup(t, [port], { isOnline: () => online, networkKey: () => network, pollMs: 20, addressMinMs: 800 })
  const saved = await s.save(s.draft(port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'unreachable')
  await blink((v) => (online = v))
  await blink((v) => (online = v))
  assert.equal((s.status(saved.id) as Down).reason, 'offline')
  const ssh = await server(
    t,
    {
      // 그사이 끊긴 연결은 받지 않는다. 받으면 연습 서버(ssh2)의 1분짜리 타이머가 남아 시험이 늦게 끝난다
      onAuth: (context, connection) => {
        const accept = setTimeout(() => context.accept(), 1500)
        connection.once('close', () => clearTimeout(accept))
        return true
      }
    },
    HOST,
    port
  )
  s.pool.recheck(saved.id)
  await until(() => ssh.attempts.some((a) => a.password !== undefined), '로그인')
  if (moved) network = 'cafe'
  await s.is(saved.id, 'connected')
  return ssh
}

test('미뤄 둔 다시 살피기는 그사이 시작한 연결을 끊고 다시 로그인하지 않는다', async (t) => {
  const ssh = await pressedWhileDeferred(t, false)
  assert.equal(ssh.logins(), 1)
})

test('그 연결을 시작한 뒤 네트워크가 바뀌었으면 다시 시작한다', async (t) => {
  const ssh = await pressedWhileDeferred(t, true)
  assert.equal(ssh.logins(), 2)
})

test('깨어난 뒤의 예외는 시한이 지나면 없어진다', async (t) => {
  const port = await closedPort()
  let online = true
  const s = setup(t, [port], { isOnline: () => online, pollMs: 20, addressMinMs: 60_000, wokeMs: 100 })
  const saved = await s.save(s.draft(port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'unreachable')
  s.pool.sleep()
  s.pool.wake()
  await sleep(200)
  await blink((v) => (online = v))
  assert.equal((s.status(saved.id) as Down).reason, 'offline')
})

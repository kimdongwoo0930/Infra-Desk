// 연결 보관소. 로그인 수와 열린 소켓은 서버가 센다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import type { DraftAuth, ServerDraft } from '../../../src/shared/models/server'
import type { ServerStatus } from '../../../src/shared/models/status'
import { handles } from '../../helpers/net'
import { HOST, OTHER, password, proxy, quiet, server, setup, until, WIN } from '../../helpers/pool'
import { begin, PASSWORD, secrets, sendBanner, states } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'

test('통과한 연결을 그대로 쓴다: 저장한 서버의 확인, 추가 중 → 저장, 비밀번호를 저장하지 않은 추가', async (t) => {
  const [a, b, c] = [await server(t), await server(t), await server(t)]
  const before = handles()
  const s = setup(t, [a.port, b.port, c.port])

  const saved = await s.save(s.draft(a.port, { password: PASSWORD }))
  await s.checkDone(s.recheck(saved.id))
  await s.is(saved.id, 'connected')

  const added = s.draft(b.port, { password: PASSWORD })
  const first = s.start(added)
  await s.checkDone(first)
  const second = await s.checks.save(WIN, added, first)
  assert.ok(second.ok)
  await s.is(second.value.id, 'connected')

  // 저장하지 않기로 하면 저장할 때 비밀번호를 보내지 않는다. 그래도 "입력 필요"가 되지 않는다
  const id = s.start(s.draft(c.port, { password: PASSWORD }))
  await s.checkDone(id)
  const third = await s.checks.save(WIN, s.draft(c.port), id)
  assert.ok(third.ok)
  assert.deepEqual(third.value.auth, { kind: 'password', saved: false })
  await s.is(third.value.id, 'connected')

  await sleep(100)
  assert.deepEqual([a.logins(), b.logins(), c.logins()], [1, 1, 1])
  assert.deepEqual([a.sockets.size, b.sockets.size, c.sockets.size], [1, 1, 1])
  const info = s.pool.infos()[second.value.id]!
  assert.deepEqual([info.hostname, info.os, info.arch], ['practice-box', 'Linux 6.8', 'aarch64'])
  assert.ok(Math.abs(Date.now() - info.bootedAt! - 3_600_000) < 10_000)

  s.pool.closeAll()
  s.checks.cancelAll()
  await quiet(before, a, b, c)
})

test('추가 중에 통과한 연결: 저장 안 함, 시간 지남, 창 닫힘, 저장 실패면 닫고, 주소를 바꾼 저장에는 붙이지 않는다', async (t) => {
  const [a, b] = [await server(t), await server(t)]
  const s = setup(t, [a.port, b.port], { addedMs: 1500 })
  const value = s.draft(a.port, { password: PASSWORD })
  const passed = async (): Promise<string> => {
    const id = s.start(value)
    await s.checkDone(id)
    assert.equal(a.sockets.size, 1)
    return id
  }
  const closed = () => until(() => a.sockets.size === 0, '닫힘')

  s.checks.cancel(WIN, await passed())
  await closed()

  await passed()
  s.checks.cancelOwner(WIN)
  await closed()

  await passed()
  await closed() // 시간 지남

  const taken = await s.save(s.draft(b.port, { name: 'taken' }))
  const duplicate = await s.checks.save(WIN, { ...value, name: 'taken' }, await passed())
  assert.equal(duplicate.ok, false)
  await closed()

  // 주소를 바꿔 저장하면 a의 연결은 닫고, 새 서버는 제 주소(b)에 따로 연결한다
  assert.equal(b.logins(), 0)
  const moved = await s.checks.save(WIN, s.draft(b.port, { password: PASSWORD }), await passed())
  assert.ok(moved.ok)
  await s.is(moved.value.id, 'connected')
  await closed()
  assert.equal(b.logins(), 1)
  assert.equal(s.status(taken.id), undefined)
})

test('자동 연결: 처음 보는 지문과 바뀐 지문에는 로그인하지 않고, 없는 비밀값은 묻지 않고 "입력 필요"', async (t) => {
  const unknown = await server(t)
  const changed = await server(t)
  const bare = await server(t)
  const keyed = await server(t)
  const browser = await server(t, {
    onNone: (_context, connection) => {
      sendBanner(connection, 'To authenticate, visit: https://login.tailscale.com/a/abc123\n')
      return true
    }
  })
  const before = handles()
  const known = [`[127.0.0.1]:${changed.port} ${OTHER.line}`, ...[bare, keyed, browser].map((x) => `[127.0.0.1]:${x.port} ${HOST.line}`)]
  const s = setup(t, [], {
    knownHosts: `${known.join('\n')}\n`,
    // 앱을 다시 켠 뒤처럼, 이번 실행에 기억한 키 암호가 없다
    wrap: (data) => ({ ...data, secrets: { ...data.secrets, passphrase: async () => undefined } })
  })
  const key = makeKey()
  execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', 'long-passphrase', '-f', key.path])
  const added = await s.data.keys.add({ name: 'k', path: key.path, passphrase: 'long-passphrase', savePassphrase: false, moveToSsh: false, fixMode: false })
  assert.ok(added.ok, JSON.stringify(added))

  const saved = async (port: number, more: Partial<ServerDraft> = { password: PASSWORD }, auth?: DraftAuth) =>
    (await s.save(s.draft(port, more, auth))).id
  const ids = {
    unknown: await saved(unknown.port),
    changed: await saved(changed.port),
    bare: await saved(bare.port, {}),
    keyed: await saved(keyed.port, {}, { kind: 'key', keyId: added.value.id }),
    browser: await saved(browser.port, {}, { kind: 'tailscale-ssh' })
  }

  s.pool.start()
  await s.is(ids.unknown, 'trust-needed')
  await s.is(ids.changed, 'key-changed')
  await s.is(ids.bare, 'input-needed')
  await s.is(ids.keyed, 'input-needed')
  await s.is(ids.browser, 'input-needed')
  assert.deepEqual(
    [s.status(ids.bare), s.status(ids.keyed), s.status(ids.browser)],
    [
      { kind: 'input-needed', need: 'password' },
      { kind: 'input-needed', need: 'passphrase' },
      { kind: 'input-needed', need: 'browser-login' }
    ]
  )
  assert.deepEqual([unknown.attempts.length, changed.attempts.length], [0, 0])
  assert.deepEqual([...bare.attempts, ...keyed.attempts].filter((a) => a.method !== 'none'), [])
  // 화면에 확인 진행을 보내지 않고 브라우저를 열지 않는다
  assert.deepEqual([s.events, s.opened], [[], []])
  await quiet(before, unknown, changed, bare, keyed, browser)
})

test('로그인 거절이면 다시 시도하지 않는다', async (t) => {
  const ssh = await server(t, { password: 'other' })
  const before = handles()
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'auth-failed')
  await sleep(200)
  assert.deepEqual([ssh.logins(), ssh.attempts.filter((a) => a.method === 'password').length], [1, 1])
  await quiet(before, ssh)
})

test('서버가 끊으면 한 번 다시 연결한다. 곧 또 끊으면 멈추고, 1분(여기서는 짧게) 넘게 있었으면 다시 연결한다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port], { stableMs: 400 })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  const drop = () => ssh.sockets.forEach((socket) => socket.destroy())
  s.pool.start()
  await s.is(saved.id, 'connected')

  drop()
  await until(() => ssh.logins() === 2, '다시 연결')
  await s.is(saved.id, 'connected')
  // 화면은 "확인 중"을 거친다
  assert.ok(s.history.some((all) => all[saved.id]?.kind === 'checking'))

  const lostAt = Date.now()
  drop()
  await s.is(saved.id, 'unreachable')
  await sleep(100)
  assert.equal(ssh.logins(), 2)
  const status = s.status(saved.id) as Extract<ServerStatus, { kind: 'unreachable' }>
  assert.ok(status.since >= lostAt && status.since <= Date.now())

  await s.checkDone(s.recheck(saved.id))
  await s.is(saved.id, 'connected')
  await sleep(500)
  drop()
  await until(() => ssh.logins() === 4, '오래 있던 연결은 다시')
  await s.is(saved.id, 'connected')
})

test('끊기고 다시 연결하지 못하면 끊긴 때부터 "응답 없음". 다시 해 봐도 그때 그대로', async (t) => {
  const ssh = await server(t)
  // 서버가 끊은 뒤의 유예는 reconnect.test.ts에서 본다
  const s = setup(t, [ssh.port], { lostMs: 0 })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  const lostAt = Date.now()
  await ssh.stop()
  await s.is(saved.id, 'unreachable')
  const first = (s.status(saved.id) as { since: number }).since
  assert.ok(first - lostAt < 200)
  await sleep(100)
  const id = s.recheck(saved.id)
  await until(() => s.events.some((c) => c.id === id && c.result === 'failed'), '실패')
  assert.equal((s.status(saved.id) as { since: number }).since, first)
})

test('답이 없어지면(소켓은 열린 채) 살피는 신호로 알고 다시 연결한다', async (t) => {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  const s = setup(t, [front.port], { keepalive: { intervalMs: 60, countMax: 2 } })
  const saved = await s.save(s.draft(front.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  // 답이 오는 동안에는 끊지 않는다
  await sleep(400)
  assert.deepEqual([ssh.logins(), s.status(saved.id)!.kind], [1, 'connected'])
  front.freeze()
  await until(() => ssh.logins() === 2, '다시 연결')
  await s.is(saved.id, 'connected')
  assert.equal(front.open.size, 2) // 옛 것은 프록시가 반만 닫힌 채 들고 있다
})

test('연결 신호 간격은 설정의 값을 연결할 때 읽는다. 연결된 때와 주의 글이 상태에 남는다', async (t) => {
  const ssh = await server(t, { none: true })
  const front = await proxy(t, ssh.port)
  let seconds = 60
  const s = setup(t, [front.port], {
    wrap: (data) => ({
      ...data,
      settings: { ...data.settings, get: () => ({ ...data.settings.get(), servers: { ...data.settings.get().servers, keepaliveSec: seconds } }) }
    })
  })
  const saved = await s.save(s.draft(front.port, { password: PASSWORD }))
  seconds = 0.06
  const before = Date.now()
  s.pool.start()
  await s.is(saved.id, 'connected')
  const status = s.status(saved.id) as Extract<ServerStatus, { kind: 'connected' }>
  assert.ok(status.since >= before && status.since <= Date.now())
  assert.match(status.notes?.join() ?? '', /키나 비밀번호 없이/)
  front.freeze()
  await until(() => ssh.logins() === 2, '다시 연결')
})

test('서버가 끊겠다고만 하고 소켓을 열어 둬도 끊긴 것으로 안다', async (t) => {
  const ssh = await server(t)
  const front = await proxy(t, ssh.port)
  const s = setup(t, [front.port])
  const saved = await s.save(s.draft(front.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  const { _protocol } = ssh.connections[0] as unknown as { _protocol: { disconnect(reason: number): void } }
  _protocol.disconnect(11)
  await until(() => ssh.logins() === 2, '다시 연결')
  await s.is(saved.id, 'connected')
})

test('rekey 때 다른 키를 내밀면 "지문 바뀜"이고 다시 시도하지 않는다', async (t) => {
  const ssh = await server(t)
  const before = handles()
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  const connection = ssh.connections[0]!
  const { _protocol } = connection as unknown as { _protocol: { _hostKeys: Record<string, unknown> } }
  _protocol._hostKeys['ssh-ed25519'] = ssh2.utils.parseKey(OTHER.private)
  connection.rekey(() => {})
  await s.is(saved.id, 'key-changed')
  await sleep(200)
  assert.equal(ssh.logins(), 1)
  await quiet(before, ssh)
})

test('사용자의 확인이 자동 연결과 겹치면 자동은 그만두고, 그만두면 앞 상태. 통과하면 새 연결로 바꾸고 옛 것을 닫는다', async (t) => {
  let hang = true
  const ssh = await server(t, { onNone: () => hang })
  const before = handles()
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))

  s.pool.start()
  await until(() => ssh.logins() === 1, '자동 연결이 로그인 중')
  hang = false
  await s.checkDone(s.recheck(saved.id))
  await s.is(saved.id, 'connected')
  await until(() => ssh.sockets.size === 1, '하나만')

  await s.checkDone(s.recheck(saved.id))
  await until(() => ssh.sockets.size === 1 && ssh.logins() === 3, '새 연결 하나만')

  // 연결돼 있는 동안 묻다가 그만두면 그대로
  const asking = s.recheck(saved.id, true)
  await s.is(saved.id, 'input-needed')
  s.checks.cancel(WIN, asking)
  await s.is(saved.id, 'connected')
  // 서버가 닫힘을 보는 것은 조금 뒤다
  await until(() => ssh.sockets.size === 1, '확인하던 연결 닫힘')

  // 틀린 비밀번호로 확인이 실패하면 상태를 이어받고 쥔 연결을 닫는다
  const wrong = s.recheck(saved.id, true)
  await s.is(saved.id, 'input-needed')
  s.checks.answer(WIN, wrong, 'wrong-password', false)
  await s.is(saved.id, 'auth-failed')
  await quiet(before, ssh)
})

test('도중에 확인 취소, 삭제, 앱 끄기: 남는 연결과 타이머가 없다', async (t) => {
  const ssh = await server(t, { onNone: () => true })
  const before = handles()
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))

  const id = s.recheck(saved.id)
  await until(() => ssh.logins() === 1, '확인')
  s.checks.cancel(WIN, id)
  // 첫 자동 연결 전에 그만둔 것이라 자동으로 연결한다
  await until(() => ssh.logins() === 2, '자동 연결')

  assert.ok((await s.data.servers.remove(saved.id)).ok)
  s.checks.serversChanged()
  assert.equal(s.status(saved.id), undefined)
  await quiet(before, ssh)

  const other = await s.save(s.draft(ssh.port, { name: 'other', password: PASSWORD }))
  s.pool.start()
  await until(() => ssh.logins() === 3, '자동 연결')
  s.pool.closeAll()
  s.checks.cancelAll()
  await quiet(before, ssh)
  s.pool.start()
  await sleep(50)
  assert.deepEqual([ssh.logins(), s.status(other.id)?.kind], [3, 'checking'])
})

test('이름만 바뀌면 그대로, 접속 정보가 바뀌면 닫고 다시 연결한다', async (t) => {
  const ssh = await server(t)
  let change: { name?: string; user?: string } = {}
  const s = setup(t, [ssh.port], {
    wrap: (data) => ({
      ...data,
      servers: {
        ...data.servers,
        list: () => data.servers.list().map((x) => ({ ...x, ...change })),
        get: (id) => {
          const found = data.servers.get(id)
          return found && { ...found, ...change }
        }
      },
      // 목록만 바꿔 흉내 내서, 비밀번호는 곳을 따지지 않고 준다
      secrets: { ...data.secrets, serverPassword: async () => PASSWORD }
    })
  })
  await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await until(() => ssh.sockets.size === 1 && Object.values(s.pool.statuses())[0]?.kind === 'connected', '연결')
  change = { name: '새 이름' }
  s.pool.serversChanged()
  await sleep(100)
  assert.equal(ssh.logins(), 1)
  change = { user: 'someone-else' }
  s.pool.serversChanged()
  await until(() => ssh.logins() === 2 && ssh.sockets.size === 1, '다시 연결')
  assert.ok(ssh.users.has('someone-else'))
})

test('한꺼번에 8대까지. 하나가 답이 없어도 나머지가 먼저 연결된다', async (t) => {
  const ssh = await server(t)
  const mute = await server(t, { onNone: () => true })
  const before = handles()
  const s = setup(t, [ssh.port, mute.port])
  const stuck = await s.save(s.draft(mute.port, { password: PASSWORD }))
  const others: string[] = []
  for (let i = 0; i < 9; i++) others.push((await s.save(s.draft(ssh.port, { name: `n${i}`, password: PASSWORD }))).id)
  s.pool.start()
  await until(() => others.every((id) => s.status(id)?.kind === 'connected'), '나머지 9대')
  assert.equal(s.status(stuck.id)!.kind, 'checking')
  s.pool.closeAll()
  await quiet(before, ssh, mute)

  const all = setup(t, [mute.port])
  for (let i = 0; i < 10; i++) await all.save(all.draft(mute.port, { name: `m${i}`, password: PASSWORD }))
  const started = mute.logins()
  all.pool.start()
  await until(() => mute.logins() === started + 8, '여덟')
  await sleep(150)
  assert.equal(mute.logins(), started + 8)
  all.pool.closeAll()
  await quiet(before, ssh, mute)
})

test('꺼져 있으면 자동 연결도 넘겨받기도 하지 않고 닫는다', async (t) => {
  const ssh = await server(t)
  const before = handles()
  const s = setup(t, [ssh.port], { enabled: false })
  const value = s.draft(ssh.port, { password: PASSWORD })
  const id = s.start(value)
  await s.checkDone(id)
  await until(() => ssh.sockets.size === 0, '닫힘')
  const saved = await s.checks.save(WIN, value, id)
  assert.ok(saved.ok)
  assert.equal(s.status(saved.value.id)!.kind, 'connected')
  s.pool.start()
  await sleep(100)
  assert.equal(ssh.logins(), 1)
  await quiet(before, ssh)
})

test('받는 쪽이 없거나, 받지 않거나, 받다가 실패하면 닫는다', async (t) => {
  const ssh = await server(t)
  const before = handles()
  let offered = 0
  const cases = [undefined, () => (offered++, false), () => {
    offered++
    throw new Error('받지 못함')
  }]
  for (const handOver of cases) {
    const check = await begin(ssh.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source, handOver }).done
    assert.equal(states(check), 'ok ok ok ok ok')
    await quiet(before, ssh)
  }
  assert.equal(offered, 2)
})

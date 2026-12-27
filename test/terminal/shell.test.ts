// 진짜 서버의 셸: 연결 하나를 같이 쓰기, 지문과 로그인, 끝남과 끊김, 닫기. 127.0.0.1의 연습 서버만
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type ssh2 from 'ssh2'
import { handles } from '../helpers/net'
import { OTHER, proxy, quiet, until } from '../helpers/pool'
import { PASSWORD } from '../helpers/ssh-auth'
import { OWNER, screen, shellServer } from '../helpers/terminal'

test('셸을 열면 xterm-256color와 IUTF8을 달라고 하고, 리눅스에는 로캘을 보내지 않는다. 친 것이 오간다', async (t) => {
  /** 받은 채널 요청(SSH_MSG_CHANNEL_REQUEST, 98)의 원문. 연습 서버의 ssh2는 터미널 모드를 풀지 못한다 */
  const requests: Buffer[] = []
  const ssh = await shellServer(t, {}, {
    onConnection: (connection) => {
      const protocol = (connection as unknown as { _protocol: { _onPayload: (payload: Buffer) => unknown } })._protocol
      const read = protocol._onPayload
      protocol._onPayload = (payload) => (payload[0] === 98 && requests.push(Buffer.from(payload)), read(payload))
    }
  })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const before = handles()
  const info = s.terminals.create(OWNER, server.id, 100, 30)!
  assert.deepEqual({ user: info.user, host: info.host }, { user: server.user, host: '127.0.0.1' })
  assert.deepEqual(await s.terminals.start(OWNER, info.id), { ok: true, mode: { kind: 'shell', why: 'off' } })
  const [shell] = ssh.shells
  assert.equal(`${shell!.pty.cols}x${shell!.pty.rows}`, '100x30')
  const pty = requests.find((r) => r.includes('pty-req'))!
  assert.ok(pty.includes('xterm-256color'))
  // 42번(IUTF8) = 1, 그리고 끝(0)
  assert.ok(pty.includes(Buffer.from([42, 0, 0, 0, 1, 0])), pty.toString('hex'))
  assert.deepEqual(shell!.env, [])
  assert.equal(s.terminals.write(OWNER, info.id, '안녕 echo'), true)
  await s.shows(info.id, '안녕 echo')
  s.terminals.resize(OWNER, info.id, 120, 40)
  await until(() => shell!.sizes.includes('120x40'), '크기 바꾸기')
  s.terminals.close(OWNER, info.id)
  await quiet(before, ssh)
})

const facts = (lines: string) => ({
  exec: (_command: string, channel: ssh2.ServerChannel) => {
    channel.write(`@@infradesk:begin\n${lines}\n@@infradesk:end\n`)
    channel.exit(0)
    channel.end()
  }
})

for (const [name, lines, expected] of [
  ['macOS 서버에만 LC_CTYPE을 보낸다', 'kernel=Darwin\nrelease=25.0\narch=arm64\nmac=macOS 15.1', ['LC_CTYPE']],
  ['OS를 모르면 로캘을 보내지 않고 셸은 열린다', 'kernel=Linux', []]
] as const) {
  test(name, async (t) => {
    const ssh = await shellServer(t, {}, facts(lines))
    const s = screen(t, [ssh.port])
    const server = await s.add(ssh.port)
    await s.open(server.id)
    assert.deepEqual(ssh.shells[0]!.env, expected)
  })
}

test('여러 탭을 한꺼번에 열어도 로그인은 한 번, 연결도 하나', async (t) => {
  const ssh = await shellServer(t, { delayMs: 10 })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const ids = await Promise.all(Array.from({ length: 8 }, () => s.open(server.id)))
  assert.equal(ssh.logins(), 1)
  assert.equal(ssh.sockets.size, 1)
  ids.forEach((id, i) => s.terminals.write(OWNER, id, `탭${i};`))
  await Promise.all(ids.map((id, i) => s.shows(id, `탭${i};`)))
  assert.equal(s.text(ids[0]!), '탭0;')
  // 하나씩 닫으면 마지막까지 연결이 남는다
  for (const id of ids.slice(1)) s.terminals.close(OWNER, id)
  await sleep(50)
  assert.equal(ssh.sockets.size, 1)
  s.terminals.close(OWNER, ids[0]!)
  await until(() => ssh.sockets.size === 0, '연결 닫힘')
})

test('서버가 채널을 더 받지 않으면 연결을 하나 더 맺고, 비면 닫는다', async (t) => {
  const ssh = await shellServer(t, { perConnection: 3 })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const ids = await Promise.all(Array.from({ length: 7 }, () => s.open(server.id)))
  assert.equal(s.terminals.links(server.id), 3)
  assert.equal(ssh.logins(), 3)
  s.terminals.close(OWNER, ids[6]!)
  await until(() => ssh.sockets.size === 2, '빈 연결 닫힘')
  // 자리가 나면 있는 연결을 다시 쓴다
  s.terminals.close(OWNER, ids[0]!)
  await sleep(50)
  await s.open(server.id)
  assert.equal(ssh.logins(), 3)
})

test('셸을 주지 않는 서버는 한 번만 로그인하고 refused', async (t) => {
  const ssh = await shellServer(t, { perConnection: 0 })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const infos = [1, 2].map(() => s.terminals.create(OWNER, server.id, 80, 24)!)
  const results = await Promise.all(infos.map((i) => s.terminals.start(OWNER, i.id)))
  assert.deepEqual(results, [{ ok: false, reason: 'refused' }, { ok: false, reason: 'refused' }])
  await until(() => ssh.sockets.size === 0, '연결 닫힘')
  assert.equal(s.terminals.count(), 0)
})

test('저장한 지문과 다르면 로그인하지 않고 열지 않는다. 모르는 지문도 건너뛰지 않는다', async (t) => {
  const changed = await shellServer(t)
  const unknown = await shellServer(t)
  const s = screen(t, [], { knownHosts: `[127.0.0.1]:${changed.port} ${OTHER.line}\n` })
  for (const [ssh, kind] of [[changed, 'key-changed'], [unknown, 'trust-needed']] as const) {
    const server = await s.add(ssh.port)
    const info = s.terminals.create(OWNER, server.id, 80, 24)!
    const result = await s.terminals.start(OWNER, info.id)
    assert.ok(!result.ok && result.reason === 'connect', JSON.stringify(result))
    assert.equal(result.status?.kind, kind)
    assert.equal(ssh.attempts.length, 0)
    assert.equal(ssh.shells.length, 0)
  }
})

test('로그인에 실패하면 함께 기다리던 탭도 같은 답을 받고 거듭 로그인하지 않는다. 다시 누르면 다시 한다', async (t) => {
  const ssh = await shellServer(t, {}, { password: '다른 비밀번호' })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const infos = [1, 2, 3].map(() => s.terminals.create(OWNER, server.id, 80, 24)!)
  const results = await Promise.all(infos.map((i) => s.terminals.start(OWNER, i.id)))
  for (const result of results) assert.ok(!result.ok && result.reason === 'connect' && result.status?.kind === 'auth-failed', JSON.stringify(result))
  assert.equal(ssh.logins(), 1)
  assert.ok(!JSON.stringify(results).includes(PASSWORD))
  const again = s.terminals.create(OWNER, server.id, 80, 24)!
  await s.terminals.start(OWNER, again.id)
  assert.equal(ssh.logins(), 2)
})

test('exit로 끝난 것은 exit, 서버가 끊은 것은 lost. 탭이 남아 있으면 연결도 남는다', async (t) => {
  const ssh = await shellServer(t)
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const first = await s.open(server.id)
  const second = await s.open(server.id)
  s.terminals.write(OWNER, first, 'exit\r')
  await s.ended(first)
  assert.deepEqual({ reason: s.ends.get(first)!.reason, code: s.ends.get(first)!.code }, { reason: 'exit', code: 3 })
  assert.equal(s.terminals.write(OWNER, first, 'x'), false)
  assert.equal(s.ends.has(second), false)
  assert.equal(ssh.sockets.size, 1)
  for (const socket of ssh.sockets) socket.destroy()
  await s.ended(second)
  assert.equal(s.ends.get(second)!.reason, 'lost')
  // 다시 연결은 새 번호로, 새 로그인
  s.terminals.close(OWNER, second)
  await s.open(server.id)
  assert.equal(ssh.logins(), 2)
})

test('답이 없는 연결은 살펴보면(잠에서 깸, 네트워크 바뀜) lost', async (t) => {
  const ssh = await shellServer(t)
  const front = await proxy(t, ssh.port)
  const s = screen(t, [front.port])
  const server = await s.add(front.port)
  const id = await s.open(server.id)
  s.terminals.probe(5000)
  await sleep(100)
  assert.equal(s.ends.size, 0)
  front.freeze()
  s.terminals.probe(100)
  await s.ended(id)
  assert.equal(s.ends.get(id)!.reason, 'lost')
})

test('서버를 편집해도 열린 셸은 두고 새 탭은 새 정보로. 목록에서 지우면 끝낸다', async (t) => {
  const ssh = await shellServer(t)
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const old = await s.open(server.id)
  const edited = await s.data.servers.update(server.id, s.draft(ssh.port, { user: 'other-user', password: PASSWORD }, { kind: 'password', saved: true }))
  assert.ok(edited.ok, JSON.stringify(edited))
  s.terminals.serversChanged()
  s.terminals.write(OWNER, old, '아직')
  await s.shows(old, '아직')
  const info = s.terminals.create(OWNER, server.id, 80, 24)!
  assert.equal(info.user, 'other-user')
  assert.ok((await s.terminals.start(OWNER, info.id)).ok)
  assert.equal(ssh.logins(), 2)
  assert.ok(ssh.users.has('other-user'))
  assert.ok((await s.data.servers.remove(server.id)).ok)
  s.terminals.serversChanged()
  assert.deepEqual([...s.ends.values()].map((e) => e.reason), ['removed', 'removed'])
  await until(() => ssh.sockets.size === 0, '연결 닫힘')
})

test('여는 동안 닫으면 채널과 연결을 남기지 않는다. 화면이 없어져도', async (t) => {
  const ssh = await shellServer(t, { delayMs: 100 })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const before = handles()
  for (const [wait, leave] of [[0, 'close'], [50, 'close'], [0, 'owner']] as const) {
    const info = s.terminals.create(OWNER, server.id, 80, 24)!
    const starting = s.terminals.start(OWNER, info.id)
    await sleep(wait)
    if (leave === 'close') s.terminals.close(OWNER, info.id)
    else s.terminals.closeOwner(OWNER)
    assert.deepEqual(await starting, { ok: false, reason: 'cancelled' })
    await quiet(before, ssh)
  }
  await s.open(server.id)
  s.terminals.closeAll()
  await quiet(before, ssh)
})

test('다른 창은 남의 번호를 다루지 못한다. 터미널 수에는 상한이 있다', async (t) => {
  const ssh = await shellServer(t)
  const s = screen(t, [ssh.port], { max: 2 })
  const server = await s.add(ssh.port)
  const id = await s.open(server.id)
  assert.deepEqual(await s.terminals.start(8, id), { ok: false, reason: 'unknown' })
  assert.deepEqual(await s.terminals.start(OWNER, id), { ok: false, reason: 'unknown' })
  assert.equal(s.terminals.write(8, id, 'x'), false)
  s.terminals.close(8, id)
  s.terminals.closeOwner(8)
  assert.equal(s.terminals.count(), 1)
  assert.ok(s.terminals.create(OWNER, server.id, 80, 24))
  assert.equal(s.terminals.create(OWNER, server.id, 80, 24), undefined)
  assert.equal(s.terminals.create(OWNER, '없는 서버', 80, 24), undefined)
})

test('기록에는 "터미널 열기"와 결과만. 오간 글은 남지 않는다', async (t) => {
  const ssh = await shellServer(t)
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const id = await s.open(server.id)
  s.terminals.write(OWNER, id, 'export TOKEN=abc123-비밀')
  await s.shows(id, 'abc123')
  const entries = s.recorded.filter((e) => e.label === '터미널 열기')
  assert.deepEqual(entries.map((e) => [e.requester, e.risk, e.command, e.result]), [['user', 'change', '(셸)', 'ok']])
  assert.ok(!JSON.stringify(s.recorded).includes('abc123'))
  assert.ok(!JSON.stringify(s.recorded).includes(PASSWORD))
})

test('서버 목록이 바뀌거나 컴퓨터가 깨어나면 조회 연결의 보관소가 알려준다', async (t) => {
  const ssh = await shellServer(t)
  const told: string[] = []
  const s = screen(t, [ssh.port], { resumed: () => told.push('resumed'), listChanged: () => told.push('list') })
  s.pool.serversChanged()
  s.pool.sleep()
  s.pool.wake()
  assert.deepEqual(told, ['list', 'resumed'])
})

test('터미널이 있는 창을 알리고, 마지막 것이 닫히면 없다고 알린다', async (t) => {
  const ssh = await shellServer(t)
  const told: [number, boolean][] = []
  const s = screen(t, [ssh.port], { held: (owner, has) => told.push([owner, has]) })
  const server = await s.add(ssh.port)
  const first = await s.open(server.id)
  const second = await s.open(server.id)
  s.terminals.close(OWNER, first)
  assert.deepEqual(told.at(-1), [OWNER, true])
  s.terminals.close(OWNER, second)
  assert.deepEqual(told.at(-1), [OWNER, false])
})

// 응답 시간: 살피는 신호의 왕복. 늦어도 끊지 않고, 못 재면 값이 없다
import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { openVerified } from '../../../src/main/ssh/connection/client'
import { practiceSshd, skipSshd } from '../../helpers/sftp-sshd'
import { slowProxy } from '../../helpers/slow-proxy'

async function open(t: TestContext) {
  const server = await practiceSshd(t)
  const proxy = await slowProxy(t, server.port, {})
  const socket = connect(proxy.port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: userInfo().username, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(5000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(server.key.private) as ssh2.ParsedKey
  const login = () => opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(5000) })
  return { connection: opened.connection, proxy, login }
}

test('로그인 전, 한꺼번에 둘, 늦은 답, 재는 중에 끊김, 끊긴 뒤', { skip: skipSshd }, async (t) => {
  const { connection, proxy, login } = await open(t)
  assert.equal(await connection.roundTrip(1000), undefined)
  assert.ok((await login()).ok)

  const both = await Promise.all([connection.roundTrip(2000), connection.roundTrip(2000)])
  assert.ok(both.every((ms) => ms !== undefined && ms >= 0 && ms < 2000), String(both))

  proxy.lag(300)
  assert.equal(await connection.roundTrip(100), undefined)
  // 늦은 답은 앞의 것의 차지다. 다음 것은 제 답을 기다린다
  const late = await connection.roundTrip(2000)
  assert.ok(late! >= 250, String(late))
  proxy.lag(0)
  await sleep(400)
  assert.ok((await connection.roundTrip(2000))! < 250)
  // 끊지 않았다. 살피는 것(probe)도 그대로 된다
  connection.probe(2000)
  assert.ok((await connection.roundTrip(2000)) !== undefined)
  assert.equal(connection.wentSilent(), false)

  proxy.mute(true)
  const cut = connection.roundTrip(10_000)
  setTimeout(() => proxy.cut(), 100)
  const started = performance.now()
  assert.equal(await cut, undefined)
  assert.ok(performance.now() - started < 3000)
  assert.equal(await connection.roundTrip(1000), undefined)
})

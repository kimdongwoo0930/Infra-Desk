// "지문 바뀜"은 깨어나거나 네트워크가 바뀌면 한 번 다시 확인한다
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { HOST, OTHER, server, setup, until, WIN, type SetupOptions } from '../../helpers/pool'
import type { ServerStatus } from '../../../src/shared/models/status'
import { PASSWORD } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'

type Blocked = Extract<ServerStatus, { kind: 'key-changed' }>
const why = (status: ServerStatus | undefined) => {
  const { reason, detail, todo } = status as Blocked
  return [reason, detail, todo]
}

/** 같은 주소에서 남의 키로 답하는 서버를 만나 "지문 바뀜"이 된 데까지 */
async function blocked(t: TestContext, options: SetupOptions = {}) {
  const other = await server(t, {}, OTHER)
  const net = { key: 'cafe' }
  const s = setup(t, [other.port], { networkKey: () => net.key, addressMinMs: 100, pollMs: 30, ...options })
  const saved = await s.save(s.draft(other.port, { password: PASSWORD }))
  await s.data.servers.setHostKey(saved.id, { type: 'ED25519', fingerprint: HOST.fingerprint })
  s.pool.start()
  await s.is(saved.id, 'key-changed')
  const first = s.status(saved.id)!
  /** 네트워크를 옮긴다 */
  const move = async (key: string) => {
    net.key = key
    await sleep(600)
  }
  return { s, id: saved.id, other, port: other.port, first, move }
}

/** 그 서버에 대해 화면에 간 상태의 종류 */
const shown = (history: Record<string, { kind: string }>[], id: string, from: number): string[] =>
  [...new Set(history.slice(from).map((all) => all[id]!.kind))]

test('아직 다른 키면 로그인하지 않고, 언제부터인지와 화면은 그대로다', async (t) => {
  const { s, id, other, first, move } = await blocked(t)
  const from = s.history.length
  await move('home')
  assert.deepEqual(s.status(id), first)
  assert.deepEqual(shown(s.history, id, from).filter((kind) => kind !== 'key-changed'), [])
  assert.equal(other.attempts.length, 0)
  assert.equal(s.pool.scheduled(), 0)
})

test('닿지 않아도 그대로이고, 다시 예약하지 않는다', async (t) => {
  const { s, id, other, first, move } = await blocked(t)
  await other.stop()
  await move('home')
  assert.deepEqual(s.status(id), first)
  assert.equal(s.pool.scheduled(), 0)
})

test('원래 키가 돌아오면 저절로 연결되고 로그인은 한 번', async (t) => {
  const { s, id, other, port, move } = await blocked(t)
  await other.stop()
  const home = await server(t, {}, HOST, port)
  await move('home')
  assert.equal(s.status(id)?.kind, 'connected')
  assert.equal(home.logins(), 1)
})

test('깨어날 때도 다시 확인한다. 저장한 비밀번호가 틀리면 인증 실패이고 한 번만', async (t) => {
  const { s, id, other, port, move } = await blocked(t)
  await other.stop()
  const home = await server(t, { password: 'changed-on-server' }, HOST, port)
  s.pool.sleep()
  s.pool.wake()
  await s.is(id, 'auth-failed')
  await move('home')
  assert.equal(home.logins(), 1)
})

test('정해진 간격으로는 다시 하지 않는다', async (t) => {
  const { s, id, other, port } = await blocked(t)
  await other.stop()
  const home = await server(t, {}, HOST, port)
  await sleep(600)
  assert.equal(s.status(id)?.kind, 'key-changed')
  assert.equal(home.sockets.size, 0)
})

test('주소가 자꾸 바뀌어도 가장 짧은 간격 안에는 한 번', async (t) => {
  const { other, move } = await blocked(t, { addressMinMs: 60_000 })
  const before = other.connections.length
  await move('a')
  await move('b')
  await move('c')
  assert.equal(other.connections.length - before, 1)
})

test('옛 확인으로 새 키를 신뢰해도, 그때 받은 것과 다른 키면 막는다', async (t) => {
  const { s, id, other, port, move } = await blocked(t)
  const check = s.recheck(id)
  await until(() => s.events.some((c) => c.id === check && c.result === 'failed'), '막힘')
  await other.stop()
  const third = await server(t, {}, makeKey(), port)
  const again = s.checks.trustChangedKey(WIN, check, OTHER.fingerprint)
  assert.ok(again.ok)
  await until(() => s.events.some((c) => c.id === again.value && c.result === 'failed'), '막힘')
  assert.equal(third.attempts.length, 0)
  assert.equal(s.data.servers.get(id)!.hostKey!.fingerprint, HOST.fingerprint)
  assert.deepEqual(why(s.status(id)), [
    'changed-while-trusting',
    '신뢰하는 사이에 서버의 지문이 달라져서 연결을 막았어요',
    ['누군가 연결을 가로채는 것일 수 있어요. 처음부터 다시 확인해 주세요']
  ])
  await move('home')
  assert.equal(third.attempts.length, 0)
})

test('신뢰를 누른 사이에 원래 키로 돌아와도 왜 안 됐는지 남는다', async (t) => {
  const { s, id, other, port, move } = await blocked(t)
  const check = s.recheck(id)
  await until(() => s.events.some((c) => c.id === check && c.result === 'failed'), '막힘')
  await other.stop()
  const home = await server(t, {}, HOST, port)
  const again = s.checks.trustChangedKey(WIN, check, OTHER.fingerprint)
  assert.ok(again.ok)
  await until(() => s.events.some((c) => c.id === again.value && c.result === 'failed'), '막힘')
  assert.equal((s.status(id) as Blocked).reason, 'changed-while-trusting')
  assert.equal(home.attempts.length, 0)
  // 다음에 저절로 다시 확인하면 원래 키라서 연결한다
  await move('home')
  assert.equal(s.status(id)?.kind, 'connected')
})

test('막은 이유마다 상태에 그 이유와 main의 글이 실린다', async (t) => {
  const revoked = await server(t)
  const known = await server(t, {}, OTHER)
  const broken = await server(t)
  const s = setup(t, [], { knownHosts: `@revoked [127.0.0.1]:${revoked.port} ${HOST.line}\n[127.0.0.1]:${known.port} ${HOST.line}\n` })
  const save = async (port: number) => (await s.save(s.draft(port, { password: PASSWORD }))).id
  const ids = [await save(revoked.port), await save(known.port), await save(broken.port)]
  await s.data.servers.setHostKey(ids[2]!, { type: 'ED25519', fingerprint: 'SHA256:broken' })
  s.pool.start()
  for (const id of ids) await s.is(id, 'key-changed')
  assert.deepEqual(ids.map((id) => why(s.status(id))), [
    ['revoked', 'known_hosts에서 취소한(@revoked) 키라서 연결을 막았어요', ['서버의 호스트 키를 새로 만들거나, 잘못 취소했으면 ~/.ssh/known_hosts의 @revoked 줄을 지워 주세요']],
    ['changed-known', 'known_hosts에 있는 키와 달라서 연결을 막았어요', undefined],
    ['stored-broken', '저장된 지문의 형식이 잘못돼서 연결을 막았어요', ['이 서버를 목록에서 삭제한 뒤 다시 추가해 주세요']]
  ])
})

test('다시 확인했을 때 이유가 달라졌으면 언제부터인지는 두고 이유와 글만 바꾼다', async (t) => {
  const { s, id, other, first, move } = await blocked(t)
  writeFileSync(join(s.home, '.ssh', 'known_hosts'), `@revoked [127.0.0.1]:${other.port} ${OTHER.line}\n`)
  const from = s.history.length
  await move('home')
  const now = s.status(id) as Blocked
  assert.deepEqual([now.reason, now.since], ['revoked', (first as Blocked).since])
  assert.deepEqual(shown(s.history, id, from), ['key-changed'])
  assert.equal(other.attempts.length, 0)
})

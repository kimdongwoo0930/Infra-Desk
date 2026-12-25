// 서버 편집의 확인과 저장. 진짜 저장소(시험용 암호화)와 127.0.0.1의 연습 서버
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Server, ServerDraft } from '../../../src/shared/models/server'
import { HOST, OTHER, server, setup, until, WIN, type SetupOptions } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'

type World = ReturnType<typeof setup>
type Practice = Awaited<ReturnType<typeof server>>

/** 그 서버가 지금까지 받은 비밀번호 */
const got = (ssh: Practice): string[] => ssh.attempts.flatMap((a) => (a.method === 'password' ? [a.password!] : []))

const last = (s: World, id: string) => s.events.findLast((c) => c.id === id)
const ends = async (s: World, id: string, ...results: string[]) => {
  await until(() => results.includes(last(s, id)?.result ?? ''), `${results.join('/')}, 지금 ${last(s, id)?.result}`)
  return last(s, id)!
}

const startEdit = (s: World, id: string, value: ServerDraft): string => {
  const result = s.checks.startEdit(WIN, id, value)
  assert.ok(result.ok, JSON.stringify(result))
  return result.value
}

const update = async (s: World, id: string, value: ServerDraft, checkId?: string): Promise<Server> => {
  const result = await s.checks.update(WIN, id, value, checkId)
  assert.ok(result.ok, JSON.stringify(result))
  // 화면에서 올 때처럼
  s.checks.serversChanged()
  return result.value
}

/** 비밀번호를 저장하고 연결까지 된 서버 */
async function connected(t: TestContext, options: SetupOptions = {}) {
  const ssh = await server(t)
  const known = `[127.0.0.1]:${ssh.port} ${HOST.line}\n[localhost]:${ssh.port} ${HOST.line}\n`
  const s = setup(t, [ssh.port], { knownHosts: known, ...options })
  const saved = await s.save(s.draft(ssh.port, { name: 'web', password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await until(() => Boolean(s.data.servers.get(saved.id)?.hostKey), '지문 저장')
  return { ssh, s, saved, same: s.draft(ssh.port, { name: 'web' }) }
}

for (const what of ['주소', '포트', '사용자'] as const) {
  test(`${what}를 바꾸면 옛 비밀번호가 한 번도 나가지 않는다 (확인, 저장 뒤의 저절로 연결, 다시 켠 뒤)`, async (t) => {
    const { ssh, s, saved, same } = await connected(t)
    const other = what === '포트' ? await server(t) : ssh
    if (other !== ssh) {
      // 새 포트의 지문은 known_hosts에 있는 셈 친다
      await s.data.servers.setHostKey((await s.save(s.draft(other.port, { name: 'seen' }, { kind: 'tailscale-ssh' }))).id, { type: 'ED25519', fingerprint: HOST.fingerprint })
    }
    const edited = { ...same, ...(what === '주소' ? { host: 'localhost' } : what === '포트' ? { port: other.port } : { user: 'someone-else' }) }
    const before = got(other).length

    const check = startEdit(s, saved.id, edited)
    const asked = await ends(s, check, 'needs-secret', 'ok', 'failed')
    assert.equal(asked.result, 'needs-secret')
    s.checks.cancel(WIN, check)
    assert.equal(got(other).length, before)

    await update(s, saved.id, edited)
    await s.is(saved.id, 'input-needed')
    assert.equal(got(other).length, before)

    s.pool.closeAll()
    const again = setup(t, [], { dir: s.dir, home: s.home })
    again.pool.start()
    await again.is(saved.id, 'input-needed')
    assert.equal(got(other).length, before)
  })
}

test('이름과 그룹만 바꾸면 같은 연결 그대로다', async (t) => {
  const { ssh, s, saved, same } = await connected(t)
  const [socket] = ssh.sockets
  const since = s.status(saved.id)
  const group = await s.data.groups.create('집')
  assert.ok(group.ok)
  await update(s, saved.id, { ...same, name: '새 이름', groupId: group.value.id })
  await sleep(150)
  assert.deepEqual([ssh.logins(), ssh.sockets.size, ssh.sockets.has(socket!), s.status(saved.id)], [1, 1, true, since])
})

test('값을 바꿔 확인했다가 되돌리고 이름만 저장하면, 확인 번호가 와도 연결을 끊지 않는다', async (t) => {
  const { ssh, s, saved, same } = await connected(t)
  const [socket] = ssh.sockets
  const check = startEdit(s, saved.id, { ...same, user: 'x', password: PASSWORD })
  await ends(s, check, 'ok', 'failed')
  const logins = ssh.logins()
  await update(s, saved.id, { ...same, name: '새 이름' }, check)
  await sleep(150)
  assert.deepEqual([ssh.logins(), ssh.sockets.has(socket!), s.status(saved.id)!.kind], [logins, true, 'connected'])
})

test('편집 확인이 실패하거나 취소돼도 살아 있는 연결과 상태가 그대로다', async (t) => {
  const { ssh, s, saved, same } = await connected(t)
  const mute = await server(t, { onNone: () => true })
  const [socket] = ssh.sockets
  const since = s.status(saved.id)
  const pushes = s.history.length
  const unchanged = () => assert.deepEqual([ssh.sockets.has(socket!), s.status(saved.id), s.history.length], [true, since, pushes])

  const wrong = startEdit(s, saved.id, { ...same, password: 'wrong' })
  await ends(s, wrong, 'failed')
  unchanged()
  const nowhere = startEdit(s, saved.id, { ...same, port: 1 })
  await ends(s, nowhere, 'failed')
  unchanged()
  const stuck = startEdit(s, saved.id, { ...same, user: 'x', port: mute.port })
  await until(() => Boolean(last(s, stuck)), '시작')
  s.checks.cancel(WIN, stuck)
  await sleep(100)
  unchanged()
  assert.equal(s.data.servers.get(saved.id)!.port, ssh.port)
})

test('주소가 그대로인데 지문이 다르면 확인도 [확인 없이 저장]도 막힌다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { name: 'web', password: PASSWORD }))
  await s.data.servers.setHostKey(saved.id, { type: 'ED25519', fingerprint: OTHER.fingerprint })
  const same = s.draft(ssh.port, { name: 'web', password: PASSWORD })

  const check = startEdit(s, saved.id, same)
  const end = await ends(s, check, 'failed', 'ok', 'needs-trust')
  assert.deepEqual([end.result, end.steps[2]!.blocked], ['failed', 'changed-app'])
  assert.equal(s.checks.trustChangedKey(WIN, check, HOST.fingerprint).ok, false)
  for (const id of [check, undefined]) {
    const result = await s.checks.update(WIN, saved.id, same, id)
    assert.equal(!result.ok && result.code, 'host-key-changed', String(id))
  }
  assert.deepEqual(got(ssh), [])
  assert.equal(s.data.servers.get(saved.id)!.hostKey!.fingerprint, OTHER.fingerprint)
})

test('주소를 바꾸면 지문을 묻고, 전에 신뢰한 것과 같으면 표시한다. 저장하면 옛 연결을 닫고 확인한 연결을 잇는다', async (t) => {
  const { ssh, s, saved, same } = await connected(t)
  const moved = await server(t)
  const edited = { ...same, port: moved.port, password: PASSWORD }

  const check = startEdit(s, saved.id, edited)
  const asked = await ends(s, check, 'needs-trust')
  assert.deepEqual([asked.sameAsBefore, asked.sameKey], [true, undefined])
  assert.equal(ssh.sockets.size, 1)
  s.checks.trust(WIN, check)
  await ends(s, check, 'ok')
  assert.equal(s.status(saved.id)!.kind, 'connected')

  const result = await update(s, saved.id, edited, check)
  assert.equal(result.hostKey!.fingerprint, HOST.fingerprint)
  await until(() => ssh.sockets.size === 0 && s.status(saved.id)?.kind === 'connected', '옮겨 감')
  await sleep(100)
  assert.deepEqual([moved.logins(), moved.sockets.size], [1, 1])
  assert.equal(await s.data.secrets.serverPassword(saved.id, result), PASSWORD)
})

test('확인한 뒤에 비밀번호를 고쳤으면 그 연결과 결과를 쓰지 않는다. 비밀번호만 바꿔도 다시 연결한다', async (t) => {
  const { ssh, s, saved, same } = await connected(t)
  const check = startEdit(s, saved.id, { ...same, password: PASSWORD })
  await ends(s, check, 'ok')
  await update(s, saved.id, { ...same, password: 'retyped' }, check)
  await s.is(saved.id, 'auth-failed')
  assert.equal(got(ssh).at(-1), 'retyped')

  await update(s, saved.id, { ...same, password: PASSWORD })
  await s.is(saved.id, 'connected')
  const logins = ssh.logins()
  await update(s, saved.id, { ...same, password: PASSWORD })
  await until(() => ssh.logins() === logins + 1 && s.status(saved.id)?.kind === 'connected', '새 연결')
})

test('편집하는 사이에 서버를 지우면 저장하지 않고, 다른 창의 확인 번호는 받지 않는다', async (t) => {
  const { s, saved, same } = await connected(t)
  const check = startEdit(s, saved.id, same)
  await ends(s, check, 'ok')
  const other = await s.checks.update(WIN + 1, saved.id, same, check)
  assert.equal(!other.ok && other.code, 'check-expired')
  const asNew = await s.checks.save(WIN, { ...same, name: 'copy' }, check)
  assert.equal(!asNew.ok && asNew.code, 'check-expired')
  await s.data.servers.remove(saved.id)
  s.checks.serversChanged()
  const gone = await s.checks.update(WIN, saved.id, same, check)
  assert.equal(!gone.ok && gone.code, 'not-found')
  assert.deepEqual(s.data.servers.list(), [])
})

test('옛 곳에서 늦게 끝난 연결은 새 주소에 지문이나 비밀번호를 남기지 못한다', async (t) => {
  const { s, saved, same } = await connected(t)
  const moved = await update(s, saved.id, { ...same, port: 1 })
  assert.deepEqual(await s.data.servers.setHostKey(saved.id, { type: 'ED25519', fingerprint: HOST.fingerprint }, saved), { ok: true, value: false })
  await s.data.secrets.rememberPassword(saved.id, PASSWORD, saved)
  assert.equal(s.data.servers.get(saved.id)!.hostKey, undefined)
  assert.equal(await s.data.secrets.serverPassword(saved.id, moved), undefined)
  assert.equal(await s.data.secrets.serverPassword(saved.id, saved), undefined)
})

test('앱을 끄고 servers.json의 포트와 지문만 다른 서버 것으로 바꿔도 저장한 비밀번호가 나가지 않고 묻는다', async (t) => {
  const { ssh, s, saved } = await connected(t)
  const other = await server(t)
  s.pool.closeAll()
  await s.data.idle()
  const path = join(s.dir, 'servers.json')
  const list = JSON.parse(readFileSync(path, 'utf8'))
  list.servers[0].port = other.port
  writeFileSync(path, JSON.stringify(list))

  const again = setup(t, [], { dir: s.dir, home: s.home })
  again.pool.start()
  await again.is(saved.id, 'input-needed')
  assert.deepEqual([got(other), got(ssh).length > 0], [[], true])
})

test('주소를 바꿨는데 지문이 전과 다르면 그렇다고 알리고 전의 지문을 함께 싣는다. 전에 신뢰한 것이 없으면 싣지 않는다', async (t) => {
  const { s, saved, same } = await connected(t)
  const elsewhere = await server(t, {}, OTHER)
  const edited = { ...same, port: elsewhere.port, password: PASSWORD }
  const asked = await ends(s, startEdit(s, saved.id, edited), 'needs-trust')
  assert.deepEqual([asked.sameAsBefore, asked.previousKey], [false, { type: 'ED25519', fingerprint: HOST.fingerprint }])

  const fresh = await s.save(s.draft(elsewhere.port, { name: 'new' }, { kind: 'tailscale-ssh' }))
  const moved = await ends(s, startEdit(s, fresh.id, s.draft(elsewhere.port, { name: 'new', user: 'x' }, { kind: 'tailscale-ssh' })), 'needs-trust')
  assert.deepEqual(['sameAsBefore' in moved, 'previousKey' in moved], [false, false])
})

test('저장한 agent의 짝이 있는 서버는 짝을 뺀 agent로 확인하거나 저장할 수 없다', async (t) => {
  const s = setup(t, [])
  const pair = { kind: 'agent' as const, identityAgent: '~/a.sock', publicKey: '~/.ssh/w.pub' }
  const saved = await s.save(s.draft(1, { name: 'web' }, pair))
  const bare = s.draft(1, { name: 'web' }, { kind: 'agent' })
  for (const auth of [bare.auth, { kind: 'agent' as const, publicKey: pair.publicKey }]) {
    const started = s.checks.startEdit(WIN, saved.id, { ...bare, auth })
    const updated = await s.checks.update(WIN, saved.id, { ...bare, auth })
    assert.deepEqual([!started.ok && started.code, !updated.ok && updated.code], ['not-offered', 'not-offered'])
  }
  assert.deepEqual(s.data.servers.get(saved.id)!.auth, pair)
})

test('확인 없이 주소를 옮긴 서버를 확인하면 전에 신뢰한 지문과 같은지 말하고, 저절로 신뢰하지 않는다', async (t) => {
  for (const [hostKey, expected] of [[HOST, [true, undefined]], [OTHER, [false, HOST.fingerprint]]] as const) {
    const { s, saved, same } = await connected(t)
    const elsewhere = await server(t, {}, hostKey)
    await update(s, saved.id, { ...same, port: elsewhere.port, password: PASSWORD })
    await s.is(saved.id, 'trust-needed')
    const asked = await ends(s, s.recheck(saved.id), 'needs-trust')
    assert.deepEqual([asked.sameAsBefore, asked.previousKey?.fingerprint], expected)
    assert.deepEqual(got(elsewhere), [])
    assert.equal(s.data.servers.get(saved.id)!.hostKey, undefined)
    // 그 서버를 다시 편집해도 같다
    const editing = await ends(s, startEdit(s, saved.id, { ...same, port: elsewhere.port, user: 'x' }), 'needs-trust')
    assert.deepEqual([editing.sameAsBefore, editing.previousKey?.fingerprint], expected)
  }
})

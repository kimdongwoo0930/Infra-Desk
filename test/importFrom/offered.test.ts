// 화면이 되돌려 보낸 경로는 방금 읽어 보여준 것만 받는다. 키 경로로 온 서버는 main이 키 목록에 넣는다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createOffered } from '../../src/main/importFrom/offered'
import type { ImportAuth, SshConfigList } from '../../src/shared/models/importFrom'
import { offeredPathsMax } from '../../src/main/config/importFrom'
import type { ServerDraft } from '../../src/shared/models/server'
import { countingAgent } from '../helpers/fake-agent'
import { server, setup, until, WIN } from '../helpers/pool'
import { PASSPHRASE } from '../helpers/ssh-auth'
import { makeKey } from '../helpers/ssh-practice'

const skip = process.platform === 'win32'

const listed = (...auths: ImportAuth[]): SshConfigList => ({
  hosts: auths.map((auth, i) => ({ alias: `h${i}`, host: '127.0.0.1', port: 22, user: 'u', auth, keyMissing: false })),
  skippedMatches: [],
  unread: [],
  unreadMore: 0,
  droppedLines: 0,
  truncated: false,
  timedOut: false
})

test('창마다, 다시 읽으면 바뀐다. 추가할 수 없는 서버의 것은 담지 않고 수에 상한', () => {
  const offered = createOffered()
  const list = listed({ kind: 'key', path: '~/a' }, { kind: 'agent', identityAgent: '~/s', publicKey: '~/p.pub' }, { kind: 'key', path: '~/jump' })
  list.hosts[2]!.blocked = { reason: 'jump', message: '' }
  offered.remember(1, list)
  const a = { kind: 'key-path', path: '~/a' } as const
  assert.deepEqual(
    [offered.allows(1, a), offered.allows(2, a), offered.allows(1, { kind: 'key-path', path: '~/jump' }), offered.allows(1, { kind: 'key-path', path: '~/s' })],
    [true, false, false, false]
  )
  const agent = (more: { identityAgent?: string; publicKey?: string }) => offered.allows(1, { kind: 'agent', ...more })
  assert.deepEqual([agent({ identityAgent: '~/s', publicKey: '~/p.pub' }), offered.allows(2, { kind: 'agent' })], [true, true])
  // 공개키를 빼거나 다른 값을 넣으면 내밀 키가 달라진다
  assert.deepEqual([agent({ identityAgent: '~/s' }), agent({ publicKey: '~/p.pub' }), agent({ identityAgent: '~/s', publicKey: '~/q.pub' })], [false, false, false])
  offered.remember(1, listed({ kind: 'key', path: '~/b' }))
  assert.equal(offered.allows(1, a), false)
  offered.forget(1)
  assert.equal(offered.allows(1, { kind: 'key-path', path: '~/b' }), false)
  offered.remember(1, listed(...Array.from({ length: offeredPathsMax + 1 }, (_, i): ImportAuth => ({ kind: 'key', path: `~/${i}` }))))
  assert.deepEqual([offeredPathsMax - 1, offeredPathsMax].map((i) => offered.allows(1, { kind: 'key-path', path: `~/${i}` })), [true, false])
})

async function world(t: TestContext, passphrase = '') {
  const key = makeKey()
  if (passphrase) execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', passphrase, '-f', key.path])
  const ssh = await server(t, { publicKeys: [key] })
  const offered = createOffered()
  const s = setup(t, [ssh.port], { offered })
  mkdirSync(join(s.home, '.ssh'), { recursive: true })
  copyFileSync(key.path, join(s.home, '.ssh', 'box'))
  execFileSync('chmod', ['600', join(s.home, '.ssh', 'box')])
  const path = '~/.ssh/box'
  offered.remember(WIN, listed({ kind: 'key', path }))
  const draft = (name: string, more: Partial<ServerDraft> = {}): ServerDraft => s.draft(ssh.port, { name, source: 'ssh-config', ...more }, { kind: 'key-path', path })
  const passed = (id: string) => until(() => s.events.some((c) => c.id === id && c.result === 'ok'), '통과')
  return { s, ssh, offered, draft, passed, key }
}

test('읽은 적 없는 키·agent 경로는 확인도 저장도 거절한다', { skip }, async (t) => {
  const { s, offered, draft } = await world(t)
  const agent = await countingAgent(t, [makeKey()])
  const bad = [
    s.draft(1, { name: 'x' }, { kind: 'key-path', path: '~/.ssh/other' }),
    s.draft(1, { name: 'y' }, { kind: 'key-path', path: '~/.ssh/./box' }),
    s.draft(1, { name: 'z' }, { kind: 'agent', identityAgent: agent.path })
  ]
  const code = (result: { ok: boolean; code?: string }) => result.code
  for (const value of bad) {
    assert.equal(code(s.checks.start(WIN, value) as never), 'not-offered')
    assert.equal(code((await s.checks.save(WIN, value)) as never), 'not-offered')
    assert.equal(code((await s.checks.save(WIN, value, 'no-such-check')) as never), 'not-offered')
  }
  // 다른 창에서 읽은 것
  assert.equal(code(s.checks.start(WIN + 1, draft('w')) as never), 'not-offered')
  s.checks.cancelOwner(WIN)
  assert.equal(code((await s.checks.save(WIN, draft('w'))) as never), 'not-offered')
  assert.deepEqual([s.data.servers.list().length, s.data.keys.list().length, agent.signs], [0, 0, 0])
  offered.remember(WIN, listed({ kind: 'agent', identityAgent: agent.path }))
  assert.equal((await s.checks.save(WIN, bad[2]!)).ok, true)
})

test('키 경로로 확인하고 저장하면 키 목록에 하나만 들어간다. 여러 대를 함께 저장해도', { skip }, async (t) => {
  const { s, draft, passed, key, ssh } = await world(t)
  const ids = ['a', 'b', 'c'].map((name) => s.start(draft(name, { host: '127.0.0.1' })))
  // 같은 주소의 확인은 하나씩 바뀌어서 마지막 것만 남는다
  await passed(ids[2]!)
  const saved = await Promise.all([
    s.checks.save(WIN, draft('c'), ids[2]!),
    s.checks.save(WIN, draft('d')),
    s.checks.save(WIN, draft('e')),
    s.checks.save(WIN, draft('f'))
  ])
  assert.ok(saved.every((r) => r.ok), JSON.stringify(saved))
  const [only, ...more] = s.data.keys.list()
  assert.equal(more.length, 0)
  assert.deepEqual([only!.name, only!.path, only!.fingerprint, only!.passphrase], ['box', '~/.ssh/box', key.fingerprint, 'none'])
  for (const result of saved) assert.deepEqual(result.ok && result.value.auth, { kind: 'key', keyId: only!.id })
  // 확인한 연결이 저장한 서버의 것이 된다
  if (saved[0]!.ok) await s.is(saved[0]!.value.id, 'connected')
  assert.ok(ssh.connections.length > 0)
})

test('서버를 저장하지 못하면 키도 남기지 않는다', { skip }, async (t) => {
  const { s, draft } = await world(t)
  assert.equal((await s.checks.save(WIN, draft('  '))).ok, false)
  assert.equal((await s.checks.save(WIN, draft('n', { groupId: 'none' }))).ok, false)
  assert.equal(s.data.keys.list().length, 0)
})

for (const remember of [false, true]) {
  test(`확인 중에 물은 키 암호는 그 키의 것이 된다 (${remember ? '저장' : '켜진 동안만'})`, { skip }, async (t) => {
    const { s, draft, passed } = await world(t, PASSPHRASE)
    const check = s.start(draft('a'))
    await until(() => s.events.some((c) => c.id === check && c.result === 'needs-secret'), '암호를 묻는다')
    s.checks.answer(WIN, check, PASSPHRASE, remember)
    await passed(check)
    const saved = await s.checks.save(WIN, draft('a'), check)
    assert.ok(saved.ok, JSON.stringify(saved))
    const key = s.data.keys.list()[0]!
    assert.equal(key.passphrase, remember ? 'keychain' : 'session')
    assert.equal(await s.data.secrets.passphrase(key.id), PASSPHRASE)
    // 같은 키를 쓰는 다음 서버는 다시 묻지 않는다
    const next = s.start(draft('b', { host: 'localhost' }))
    await until(() => s.events.some((c) => c.id === next && c.result !== 'running'), '결과')
    assert.notEqual(s.events.filter((c) => c.id === next).at(-1)!.result, 'needs-secret')
  })
}

test('암호 걸린 키를 확인 없이 저장하면 넣기만 하고, 연결할 때 묻는다', { skip }, async (t) => {
  const { s, draft } = await world(t, PASSPHRASE)
  const saved = await s.checks.save(WIN, draft('a'))
  assert.ok(saved.ok, JSON.stringify(saved))
  assert.equal(s.data.keys.list()[0]!.passphrase, 'session')
  await s.is(saved.value.id, 'input-needed')
})

test('키가 아닌 파일이면 저장하지 않는다', { skip }, async (t) => {
  const { s, draft } = await world(t)
  writeFileSync(join(s.home, '.ssh', 'box'), 'hello')
  const saved = await s.checks.save(WIN, draft('a'))
  assert.deepEqual([saved.ok, s.data.servers.list().length, s.data.keys.list().length], [false, 0, 0])
})

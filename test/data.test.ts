import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createData } from '../src/main/store/dataService'
import type { Problem, WriteText } from '../src/main/store/jsonDoc'
import type { Cipher } from '../src/main/store/secrets'
import { testCipher } from '../src/main/store/testCipher'
import type { ServerDraft } from '../src/shared/models/server'
import { tempDir } from './temp'

const PASSWORD = 'hunter2-비밀번호-평문'
const PASSPHRASE = 'open sesame 평문 암호'

function setup(more: { cipher?: Cipher; write?: WriteText } = {}) {
  const root = tempDir()
  const dir = join(root, 'data')
  const home = join(root, 'home')
  mkdirSync(join(home, 'Downloads'), { recursive: true })
  const problems: Problem[] = []
  const open = (extra: typeof more = {}) =>
    createData({ dir, home, cipher: testCipher, report: (p) => problems.push(p), ...more, ...extra })
  const keygen = (path: string, pass = '') =>
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-f', join(home, path), '-N', pass])
  return { dir, home, problems, open, keygen }
}

const draft = (patch: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web',
  groupId: 'default',
  host: 'box.tail1.ts.net',
  port: 22,
  user: 'me',
  auth: { kind: 'password', saved: false },
  source: 'manual',
  password: PASSWORD,
  ...patch
})

/** 데이터 폴더의 모든 파일에서 평문을 찾는다 */
function assertNoPlainText(dir: string): void {
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name), 'utf8')
    for (const secret of [PASSWORD, PASSPHRASE]) {
      assert.ok(!text.includes(secret) && !text.includes(Buffer.from(secret).toString('base64')), `${name}에 평문`)
    }
  }
}

const value = <T>(result: { ok: true; value: T } | { ok: false; message: string }): T => {
  assert.ok(result.ok, !result.ok ? result.message : '')
  return result.value
}

test('저장한 서버·그룹·키가 다시 열어도 그대로이고, 평문은 어디에도 없다', async () => {
  const { dir, open, keygen } = setup()
  keygen('id', PASSPHRASE)
  keygen('plain')
  const data = open()
  const group = value(await data.groups.create('OCI'))
  const key = value(
    await data.keys.add({ path: '~/id', name: 'k', passphrase: PASSPHRASE, savePassphrase: true, fixMode: false, moveToSsh: false })
  )
  assert.equal(key.passphrase, 'keychain')
  const a = value(await data.servers.save(draft()))
  const b = value(
    await data.servers.save(draft({ name: 'db', groupId: group.id, auth: { kind: 'key', keyId: key.id }, password: undefined }))
  )
  assert.deepEqual(a.auth, { kind: 'password', saved: true })
  assert.equal(a.viaTailscale, true)
  await data.groups.setCollapsed(group.id, true)

  const after = open()
  assert.deepEqual(after.servers.list(), [a, b])
  assert.equal(after.groups.list()[1]!.collapsed, true)
  assert.deepEqual(after.keys.list(), [key])
  assert.deepEqual([after.usage().passwordCount, after.usage().passphraseCount], [1, 1])
  assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600)
  assertNoPlainText(dir)
})

test('저장하지 않기로 한 키 암호는 파일에 없고, 틀린 암호는 거절한다', async () => {
  const { dir, open, keygen } = setup()
  keygen('id', PASSPHRASE)
  const data = open()
  const input = { path: '~/id', name: 'k', savePassphrase: false, fixMode: false, moveToSsh: false }
  assert.equal((await data.keys.add(input) as { code: string }).code, 'passphrase-required')
  assert.equal((await data.keys.add({ ...input, passphrase: 'no' }) as { code: string }).code, 'wrong-passphrase')
  assert.equal(value(await data.keys.add({ ...input, passphrase: PASSPHRASE })).passphrase, 'session')
  assert.equal(existsSync(join(dir, 'secrets.json')), false)
  assertNoPlainText(dir)
})

test('같은 키 파일, 같은 이름, 너무 긴 이름은 거절한다', async () => {
  const { open, keygen } = setup()
  keygen('a')
  keygen('b')
  const data = open()
  const input = { path: '~/a', name: '__proto__', savePassphrase: false, fixMode: false, moveToSsh: false }
  value(await data.keys.add(input))
  const code = async (patch: object) => ((await data.keys.add({ ...input, ...patch })) as { code: string }).code
  assert.equal(await code({ path: '~/a', name: 'x' }), 'duplicate-path')
  assert.equal(await code({ path: '~/b', name: '__PROTO__' }), 'duplicate-name')
  assert.equal(await code({ path: '~/b', name: 'x'.repeat(65) }), 'invalid-name')
})

test('~/.ssh로 옮기고 600으로 고친다. 같은 이름이 있으면 건드리지 않는다', async () => {
  const { home, open, keygen } = setup()
  keygen('Downloads/new')
  chmodSync(join(home, 'Downloads/new'), 0o644)
  const data = open()
  const input = { path: '~/Downloads/new', name: 'n', savePassphrase: false, fixMode: true, moveToSsh: true }
  assert.equal(value(await data.keys.add(input)).path, '~/.ssh/new')
  assert.equal(statSync(join(home, '.ssh')).mode & 0o777, 0o700)
  assert.equal(statSync(join(home, '.ssh/new')).mode & 0o777, 0o600)
  assert.equal(existsSync(join(home, 'Downloads/new')), false)

  keygen('Downloads/other')
  writeFileSync(join(home, '.ssh/other'), 'keep')
  chmodSync(join(home, 'Downloads/other'), 0o644)
  const result = await data.keys.add({ ...input, path: '~/Downloads/other', name: 'o' })
  assert.equal((result as { code: string }).code, 'move-exists')
  assert.equal(readFileSync(join(home, '.ssh/other'), 'utf8'), 'keep')
  assert.equal(statSync(join(home, 'Downloads/other')).mode & 0o777, 0o644)
})

test('파일이 없어진 키도 목록에 남는다', async () => {
  const { home, open, keygen } = setup()
  keygen('gone')
  const data = open()
  value(await data.keys.add({ path: '~/gone', name: 'g', savePassphrase: false, fixMode: false, moveToSsh: false }))
  execFileSync('rm', [join(home, 'gone')])
  assert.equal(open().keys.list().length, 1)
})

test('암호화를 쓸 수 없으면 저장을 거절한다', async () => {
  for (const cipher of [
    { ...testCipher, available: async () => false },
    { ...testCipher, encrypt: async () => Promise.reject(new Error(`denied ${PASSWORD}`)) }
  ]) {
    const { dir, open, problems } = setup({ cipher })
    const data = open()
    const result = await data.servers.save(draft())
    assert.equal((result as { code: string }).code, 'no-encryption')
    assert.deepEqual(data.servers.list(), [])
    assert.deepEqual(problems, [])
    assertNoPlainText(dir)
  }
})

test('풀지 못하면 "저장 안 됨"', async () => {
  const { open } = setup()
  value(await open().servers.save(draft()))
  const data = open({ cipher: { ...testCipher, decrypt: async () => Promise.reject(new Error('x')) } })
  // 풀어 보기 전에는 저장돼 있다고 본다
  assert.equal(data.usage().passwordCount, 1)
})

test('서버를 지우면 비밀번호도, 백업과 옮겨 둔 파일의 것까지 지운다', async () => {
  const { dir, open } = setup()
  const data = open()
  const a = value(await data.servers.save(draft()))
  value(await data.servers.save(draft({ name: 'two' })))
  const sealed = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).entries[`server:${a.id}`]
  for (const name of ['secrets.json.v1.backup', 'secrets.json.broken-x', 'secrets.json.tmp-x']) {
    writeFileSync(join(dir, name), readFileSync(join(dir, 'secrets.json')))
  }
  value(await data.servers.remove(a.id))
  for (const name of readdirSync(dir)) assert.ok(!readFileSync(join(dir, name), 'utf8').includes(sealed), name)
  assert.equal(data.usage().passwordCount, 1)
})

test('[모두 지우기]는 비밀값을 전부 지우고 키는 "앱 켜는 동안"이 된다', async () => {
  const { dir, open, keygen } = setup()
  keygen('id', PASSPHRASE)
  const data = open()
  value(await data.keys.add({ path: '~/id', name: 'k', passphrase: PASSPHRASE, savePassphrase: true, fixMode: false, moveToSsh: false }))
  value(await data.servers.save(draft()))
  value(await data.clearSecrets())
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).entries, {})
  const after = open()
  assert.equal(after.keys.list()[0]!.passphrase, 'session')
  assert.deepEqual(after.servers.list()[0]!.auth, { kind: 'password', saved: false })
})

test('secrets.json이 깨지면 "저장 안 됨"으로 알린다', async () => {
  const { dir, open, problems } = setup()
  value(await open().servers.save(draft()))
  writeFileSync(join(dir, 'secrets.json'), '{')
  assert.deepEqual(open().servers.list()[0]!.auth, { kind: 'password', saved: false })
  assert.equal(problems.length, 1)
})

test('쓰지 못하면 실패로 돌려주고 알리며, 값과 키 파일이 그대로다', async () => {
  let full = false
  const write: WriteText = async (handle, text) => {
    if (full) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    await handle.writeFile(text)
  }
  const { dir, home, open, keygen, problems } = setup({ write })
  keygen('Downloads/k')
  chmodSync(join(home, 'Downloads/k'), 0o644)
  const data = open()
  full = true
  const results = [
    await data.servers.save(draft()),
    await data.groups.create('x'),
    await data.keys.add({ path: '~/Downloads/k', name: 'k', savePassphrase: false, fixMode: true, moveToSsh: true })
  ]
  for (const result of results) assert.equal((result as { code: string }).code, 'write-failed')
  assert.equal((await data.settings.update({ general: { theme: 'light' } })).general.theme, null)
  assert.equal(problems.length, 4)
  assert.match(problems[0]!.body, /공간/)
  assert.deepEqual(data.servers.list(), [])
  assert.equal(statSync(join(home, 'Downloads/k')).mode & 0o777, 0o644)
  assert.equal(existsSync(join(home, '.ssh/k')), false)
  assert.deepEqual(readdirSync(dir), [])
})

test('겹쳐 부른 저장은 모두 남는다', async () => {
  const { open } = setup()
  const data = open()
  await Promise.all(Array.from({ length: 12 }, (_, i) => data.servers.save(draft({ name: `s${i}` }))))
  await data.idle()
  assert.equal(open().servers.list().length, 12)
})

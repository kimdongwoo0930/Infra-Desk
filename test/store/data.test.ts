import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createData } from '../../src/main/store/dataService'
import type { Problem, WriteText } from '../../src/main/store/jsonDoc'
import type { Cipher } from '../../src/main/store/secrets'
import { testCipher } from '../../src/main/store/testCipher'
import type { ServerDraft } from '../../src/shared/models/server'
import { tempDir, unixModes } from '../helpers/temp'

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
  if (unixModes) assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600)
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
  if (unixModes) assert.equal(statSync(join(home, '.ssh')).mode & 0o777, 0o700)
  if (unixModes) assert.equal(statSync(join(home, '.ssh/new')).mode & 0o777, 0o600)
  assert.equal(existsSync(join(home, 'Downloads/new')), false)

  keygen('Downloads/other')
  writeFileSync(join(home, '.ssh/other'), 'keep')
  chmodSync(join(home, 'Downloads/other'), 0o644)
  const result = await data.keys.add({ ...input, path: '~/Downloads/other', name: 'o' })
  assert.equal((result as { code: string }).code, 'move-exists')
  assert.equal(readFileSync(join(home, '.ssh/other'), 'utf8'), 'keep')
  if (unixModes) assert.equal(statSync(join(home, 'Downloads/other')).mode & 0o777, 0o644)
})

test('파일이 없어진 키도 목록에 남는다', async () => {
  const { home, open, keygen } = setup()
  keygen('gone')
  const data = open()
  value(await data.keys.add({ path: '~/gone', name: 'g', savePassphrase: false, fixMode: false, moveToSsh: false }))
  rmSync(join(home, 'gone'))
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

test('서버를 지우면 비밀번호와 백업의 것을 지우고, 옮겨 둔 파일은 남긴다', async () => {
  const { dir, open } = setup()
  const data = open()
  const a = value(await data.servers.save(draft()))
  value(await data.servers.save(draft({ name: 'two' })))
  const sealed = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).entries[`server:${a.id}`]
  for (const name of ['secrets.json.v1.backup', 'secrets.json.broken-x', 'secrets.json.newer-x', 'secrets.json.tmp-x']) {
    writeFileSync(join(dir, name), readFileSync(join(dir, 'secrets.json')))
  }
  value(await data.servers.remove(a.id))
  const holds = readdirSync(dir).filter((name) => readFileSync(join(dir, name), 'utf8').includes(sealed))
  assert.deepEqual(holds.sort(), ['secrets.json.broken-x', 'secrets.json.newer-x'])
  assert.deepEqual([data.usage().passwordCount, data.usage().secretCopies], [1, 2])
  // [모두 지우기]는 옮겨 둔 것까지
  value(await data.clearSecrets())
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('secrets.json')), ['secrets.json'])
})

test('목록을 저장하지 못하면 비밀번호는 남는다', async () => {
  let deny = false
  const write: WriteText = async (handle, text) => {
    if (deny && text.includes('"servers"')) throw Object.assign(new Error('x'), { code: 'EPERM' })
    await handle.writeFile(text)
  }
  const { open, problems } = setup({ write })
  const data = open()
  const a = value(await data.servers.save(draft()))
  deny = true
  assert.equal((await data.servers.remove(a.id)).ok, false)
  assert.equal(data.usage().passwordCount, 1)
  assert.deepEqual(data.servers.list()[0]!.auth, { kind: 'password', saved: true })
  assert.match(problems[0]!.body, /권한/)
  assert.ok(!problems[0]!.body.includes('EPERM'))
})

test('서버는 지웠는데 비밀번호를 못 지우면 사실대로 알리고, 개수에 남는다', async () => {
  let deny = false
  const write: WriteText = async (handle, text) => {
    if (deny && text.includes('"entries"')) throw Object.assign(new Error('x'), { code: 'ENOSPC' })
    await handle.writeFile(text)
  }
  const { open, problems } = setup({ write })
  const data = open()
  const a = value(await data.servers.save(draft()))
  deny = true
  value(await data.servers.remove(a.id))
  assert.match(problems[0]!.title, /비밀번호를 지우지 못했어요/)
  assert.equal(data.usage().passwordCount, 1)
})

test('주인 없는 비밀값은 켤 때 지우지 않는다. 옮긴 목록을 되돌리면 다시 "저장됨"', async () => {
  const { dir, open, problems } = setup()
  const a = value(await open().servers.save(draft()))
  const sealed = (): string[] => Object.keys(JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).entries)
  const list = join(dir, 'servers.json')
  const good = readFileSync(list, 'utf8')

  // 더 새 형식이라 옮겨 둔 것을 사용자가 고치려고 폴더 밖으로 뺀다
  writeFileSync(list, JSON.stringify({ ...JSON.parse(good), version: 99 }))
  await open().idle()
  const copy = readdirSync(dir).find((name) => name.startsWith('servers.json.'))!
  const away = join(dir, '..', copy)
  renameSync(join(dir, copy), away)
  assert.equal(problems.length, 1)

  // 그동안 새 목록으로 여러 번 켠다
  value(await open().servers.save(draft({ name: 'two', auth: { kind: 'agent' }, password: undefined })))
  for (const _ of [1, 2, 3]) {
    const again = open()
    await again.idle()
    assert.equal(again.usage().passwordCount, 1)
    assert.deepEqual(sealed(), [`server:${a.id}`])
  }

  writeFileSync(list, good)
  const restored = open()
  await restored.idle()
  assert.deepEqual(restored.servers.list()[0]!.auth, { kind: 'password', saved: true })
  // 주인이 없어도 [모두 지우기]로는 지워진다
  rmSync(list)
  const orphaned = open()
  assert.equal(orphaned.usage().passwordCount, 1)
  value(await orphaned.clearSecrets())
  assert.deepEqual(sealed(), [])
})

test('secrets.json을 읽지 못하면 삭제와 모두 지우기를 성공이라고 하지 않는다', async () => {
  const { dir, open, problems } = setup()
  const a = value(await open().servers.save(draft()))
  rmSync(join(dir, 'secrets.json'))
  mkdirSync(join(dir, 'secrets.json'))
  const data = open()
  assert.equal(data.usage().secretsUnknown, true)
  assert.equal((await data.servers.remove(a.id)).ok, false)
  assert.equal(data.servers.list().length, 1)
  assert.equal((await data.clearSecrets()).ok, false)
  assert.ok(problems.some((p) => p.title === '지우지 않았어요'))
})

test('[모두 지우기]가 중간에 실패하면 남은 것을 말한다', async () => {
  let deny = ''
  const write: WriteText = async (handle, text) => {
    if (deny && text.includes(deny)) throw Object.assign(new Error('x'), { code: 'ENOSPC' })
    await handle.writeFile(text)
  }
  const { open, keygen, problems } = setup({ write })
  keygen('id', PASSPHRASE)
  const data = open()
  value(await data.keys.add({ path: '~/id', name: 'k', passphrase: PASSPHRASE, savePassphrase: true, fixMode: false, moveToSsh: false }))
  value(await data.servers.save(draft()))

  deny = '"keys"'
  assert.equal((await data.clearSecrets()).ok, false)
  assert.equal(problems.at(-1)!.title, '아무것도 지우지 않았어요')
  assert.deepEqual([data.usage().passwordCount, data.usage().passphraseCount], [1, 1])

  deny = '"entries"'
  assert.equal((await data.clearSecrets()).ok, false)
  assert.match(problems.at(-1)!.body, /비밀번호 1개, 키 암호 1개가 남아/)
  assert.equal(data.keys.list()[0]!.passphrase, 'keychain')
})

test('다른 방식으로 암호화한 secrets.json은 풀지도 덮지도 않는다', async () => {
  const { dir, open, problems } = setup()
  const a = value(await open().servers.save(draft()))
  const before = readFileSync(join(dir, 'secrets.json'), 'utf8')
  assert.equal(JSON.parse(before).cipher, 'test')
  let opened = 0
  const other: Cipher = { ...testCipher, kind: 'safeStorage', decrypt: async () => (opened++, '') }
  const data = open({ cipher: other })
  await data.idle()
  assert.match(problems[0]!.title, /다른 방식/)
  assert.deepEqual(data.servers.list()[0]!.auth, { kind: 'password', saved: false })
  assert.equal((await data.servers.save(draft({ name: 'two' }))).ok, false)
  assert.equal((await data.servers.remove(a.id)).ok, false)
  assert.equal((await data.clearSecrets()).ok, false)
  assert.equal(readFileSync(join(dir, 'secrets.json'), 'utf8'), before)
  assert.equal(opened, 0)
})

test('옮기기가 중간에 실패하면 새로 만든 것을 지우고 원래대로', { skip: !unixModes && 'Windows에는 폴더를 못 쓰게 하는 chmod가 없음' }, async () => {
  const { home, open, keygen } = setup()
  keygen('Downloads/k')
  chmodSync(join(home, 'Downloads/k'), 0o644)
  const data = open()
  const input = { path: '~/Downloads/k', name: 'k', savePassphrase: false, fixMode: true, moveToSsh: true }
  chmodSync(join(home, 'Downloads'), 0o500)
  const result = await data.keys.add(input)
  chmodSync(join(home, 'Downloads'), 0o700)
  assert.equal((result as { code: string }).code, 'move-failed')
  assert.equal(existsSync(join(home, '.ssh')), false)
  if (unixModes) assert.equal(statSync(join(home, 'Downloads/k')).mode & 0o777, 0o644)
  // 고친 뒤 다시 하면 된다
  assert.equal(value(await data.keys.add(input)).path, '~/.ssh/k')
})

test('다운로드 폴더의 키만 옮긴다. 안의 링크 폴더로 밖의 파일을 옮기지 않는다', async () => {
  const { home, open, keygen } = setup()
  mkdirSync(join(home, 'else'))
  keygen('else/k')
  symlinkSync(join(home, 'else'), join(home, 'Downloads/dir'))
  const data = open()
  for (const path of ['~/else/k', '~/Downloads/dir/k']) {
    const result = await data.keys.add({ path, name: 'k', savePassphrase: false, fixMode: false, moveToSsh: true })
    assert.equal((result as { code: string }).code, 'not-downloads', path)
  }
  assert.equal(existsSync(join(home, 'else/k')), true)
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
  if (unixModes) assert.equal(statSync(join(home, 'Downloads/k')).mode & 0o777, 0o644)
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

test('오래 푸는 키를 추가하는 동안 다른 저장은 기다리지 않고, 그만두면 저장하지 않는다', async () => {
  const s = setup()
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-a', '200', '-f', join(s.home, 'slow'), '-N', PASSPHRASE])
  const data = s.open()
  const input = { path: '~/slow', name: 'slow', passphrase: PASSPHRASE, savePassphrase: false, fixMode: false, moveToSsh: false }
  let settled = false
  const adding = data.keys.add(input, 1).finally(() => (settled = true))
  await data.settings.update({ general: { theme: 'light' } })
  assert.equal(settled, false)
  data.keys.cancelAdd(1)
  assert.equal(((await adding) as { code: string }).code, 'cancelled')
  assert.deepEqual(data.keys.list(), [])
})

test('암호를 푸는 사이에 같은 파일에 덮어쓰면 저장하지 않는다', async () => {
  const s = setup()
  const path = join(s.home, 'slow')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-a', '100', '-f', path, '-N', PASSPHRASE])
  s.keygen('other')
  const data = s.open()
  const adding = data.keys.add({ path: '~/slow', name: 'slow', passphrase: PASSPHRASE, savePassphrase: false, fixMode: false, moveToSsh: false }, 1)
  await sleep(150)
  writeFileSync(path, readFileSync(join(s.home, 'other')))
  assert.equal(((await adding) as { code: string }).code, 'key-changed')
  assert.deepEqual(data.keys.list(), [])
})

test('저장하는 중(비밀값 암호화)에 그만두면 옮긴 파일, 권한, 저장한 암호를 되돌린다', async () => {
  let release = (): void => {}
  let entered = false
  const gate = new Promise<void>((r) => (release = r))
  const s = setup({
    cipher: {
      ...testCipher,
      encrypt: async (text: string) => {
        entered = true
        await gate
        return testCipher.encrypt(text)
      }
    }
  })
  const path = join(s.home, 'Downloads', 'k')
  s.keygen('Downloads/k', PASSPHRASE)
  chmodSync(path, 0o644)
  const data = s.open()
  const adding = data.keys.add({ path: '~/Downloads/k', name: 'k', passphrase: PASSPHRASE, savePassphrase: true, fixMode: true, moveToSsh: true }, 1)
  while (!entered) await sleep(5)
  data.keys.cancelAdd(1)
  release()
  assert.equal(((await adding) as { code: string }).code, 'cancelled')
  assert.deepEqual([existsSync(path), existsSync(join(s.home, '.ssh', 'k'))], [true, false])
  if (unixModes) assert.equal(statSync(path).mode & 0o777, 0o644)
  assert.deepEqual([data.keys.list().length, data.usage().passphraseCount], [0, 0])
})

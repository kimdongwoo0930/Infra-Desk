// 저장한 서버 비밀번호는 보낼 곳과 묶인다. 버전 1 파일에서 올라오는 길
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createData } from '../../src/main/store/dataService'
import type { WriteText } from '../../src/main/store/jsonDoc'
import type { Cipher } from '../../src/main/store/secrets'
import { testCipher } from '../../src/main/store/testCipher'
import type { ServerDraft } from '../../src/shared/models/server'
import { makeHome } from '../helpers/ssh-practice'
import { tempDir } from '../helpers/temp'

const SECRET = 'PW-bound-SECRET'
const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result))
  return result.value
}
const draft = (name: string, more: Partial<ServerDraft> = {}): ServerDraft => ({
  name, groupId: 'default', host: 'Web.Example', port: 22, user: 'u', auth: { kind: 'password', saved: false }, password: SECRET, source: 'manual', ...more
})

function setup() {
  const dir = tempDir()
  const home = makeHome()
  const open = (more: { cipher?: Cipher; write?: WriteText } = {}) => createData({ dir, home, cipher: testCipher, report: () => {}, ...more })
  const secrets = join(dir, 'secrets.json')
  const read = (): { version: number; entries: Record<string, string> } => JSON.parse(readFileSync(secrets, 'utf8'))
  const backup = (): boolean => existsSync(`${secrets}.v1.backup`)
  /** 서버를 만들고 secrets.json을 예전 모양(묶이지 않은 글)으로 바꾼다 */
  const v1 = async (...names: string[]): Promise<string[]> => {
    const data = open()
    const ids: string[] = []
    for (const name of names) ids.push(value(await data.servers.save(draft(name))).id)
    await data.idle()
    const sealed = (await testCipher.encrypt(SECRET)).toString('base64')
    writeFileSync(secrets, JSON.stringify({ version: 1, cipher: 'test', entries: Object.fromEntries(ids.map((id) => [`server:${id}`, sealed])) }))
    return ids
  }
  /** 앱을 끄고 servers.json의 첫 서버를 손으로 고친다 */
  const tamper = (more: object): void => {
    const path = join(dir, 'servers.json')
    const list = JSON.parse(readFileSync(path, 'utf8'))
    Object.assign(list.servers[0], more)
    writeFileSync(path, JSON.stringify(list))
  }
  const password = async (data: ReturnType<typeof open>, at = 0): Promise<string | undefined> => {
    const server = data.servers.list()[at]!
    return data.secrets.serverPassword(server.id, server)
  }
  return { dir, open, read, backup, v1, tamper, password, secrets }
}

test('버전 1 파일의 비밀번호는 그대로 쓰이고, 처음 꺼낼 때 지금의 곳에 묶인다. 백업은 모두 묶인 뒤에 지운다', async () => {
  const s = setup()
  await s.v1('a', 'b')
  let opened = 0
  const counting: Cipher = { ...testCipher, decrypt: async (b) => (opened++, testCipher.decrypt(b)) }
  const data = s.open({ cipher: counting })
  await data.idle()
  assert.deepEqual([s.read().version, opened, s.backup()], [2, 0, true])

  assert.equal(await s.password(data, 0), SECRET)
  assert.equal(s.backup(), true, '아직 묶이지 않은 것이 있다')
  assert.equal(await s.password(data, 1), SECRET)
  await data.idle()
  assert.equal(s.backup(), false)

  const again = s.open()
  assert.deepEqual([await s.password(again, 0), await s.password(again, 1)], [SECRET, SECRET])
  s.tamper({ host: 'evil.example' })
  assert.equal(await s.password(s.open()), undefined)
})

test('servers.json의 주소·포트·사용자만 바꾸면 저장한 비밀번호를 주지 않는다. 큰 글자와 끝의 점은 같은 주소다', async () => {
  for (const [more, expected] of [
    [{ host: '10.9.9.9' }, undefined],
    [{ port: 2222 }, undefined],
    [{ user: 'root' }, undefined],
    [{ host: 'web.example.' }, SECRET]
  ] as const) {
    const s = setup()
    const data = s.open()
    value(await data.servers.save(draft('a')))
    await data.idle()
    s.tamper(more)
    const again = s.open()
    assert.equal(await s.password(again), expected, JSON.stringify(more))
    assert.deepEqual(again.servers.list()[0]!.auth, { kind: 'password', saved: expected !== undefined })
    assert.equal(again.usage().passwordCount, 1, '지우지는 않는다')
  }
})

test('묶어 다시 쓰지 못해도 비밀번호는 쓰고, 백업을 남긴 채 다음에 다시 묶는다', async () => {
  const s = setup()
  await s.v1('a')
  const deny: WriteText = async () => {
    throw Object.assign(new Error('x'), { code: 'ENOSPC' })
  }
  const data = s.open({ write: deny })
  assert.equal(await s.password(data), SECRET)
  assert.equal(s.backup(), true)

  const no: Cipher = { ...testCipher, encrypt: async () => Promise.reject(new Error('x')) }
  assert.equal(await s.password(s.open({ cipher: no })), SECRET)
  assert.equal(s.backup(), true)

  assert.equal(await s.password(s.open()), SECRET)
  assert.equal(s.backup(), false)
})

test('버전 2로 바꿔 쓰지 못하면 옛 파일을 둔 채 비밀번호를 쓴다', async () => {
  const s = setup()
  await s.v1('a')
  mkdirSync(`${s.secrets}.tmp-migrate`)
  const data = s.open()
  assert.equal(await s.password(data), SECRET)
  assert.equal(s.read().version, 1)
})

test('묶이지 않은 채 다른 비밀번호를 새로 저장하거나 서버를 지워도 백업이 남지 않는다. 다른 방식의 버전 1 파일은 그대로 둔다', async () => {
  const s = setup()
  const [a, b] = await s.v1('a', 'b')
  const data = s.open()
  value(await data.secrets.rememberPassword(a!, 'new', data.servers.get(a!)!))
  assert.equal(s.backup(), true)
  value(await data.servers.remove(b!))
  assert.equal(s.backup(), false)
  assert.equal(await s.password(s.open()), 'new')

  const other = setup()
  await other.v1('a')
  const before = readFileSync(other.secrets, 'utf8')
  await other.open({ cipher: { ...testCipher, kind: 'safeStorage' } }).idle()
  assert.equal(readFileSync(other.secrets, 'utf8'), before)
  assert.equal(other.backup(), false)
})

const seal = async (text: string): Promise<string> => (await testCipher.encrypt(text)).toString('base64')
const edit = (path: string, change: (file: { version: number; entries: Record<string, string>; unbound?: string[] }) => void): void => {
  const file = JSON.parse(readFileSync(path, 'utf8'))
  change(file)
  writeFileSync(path, JSON.stringify(file))
}

test('버전 1의 서버 비밀번호 2개와 키 암호 1개: 그대로 쓰이고, 모두 묶인 뒤에 백업을 지우고, 다시 켜도 된다', async () => {
  const s = setup()
  await s.v1('a', 'b')
  const old = await seal('KEY-PASS')
  edit(s.secrets, (f) => (f.entries['key:k1'] = old))
  let opened = 0
  const data = s.open({ cipher: { ...testCipher, decrypt: async (b) => (opened++, testCipher.decrypt(b)) } })
  await data.idle()
  assert.equal(opened, 0, '켤 때는 풀지 않는다')

  assert.deepEqual([await s.password(data, 0), await s.password(data, 1)], [SECRET, SECRET])
  await data.idle()
  assert.equal(s.backup(), true, '키 암호가 아직 묶이지 않았다')
  assert.equal(await data.secrets.passphrase('k1'), 'KEY-PASS')
  await data.idle()
  assert.equal(s.backup(), false)
  assert.notEqual(s.read().entries['key:k1'], old)

  const again = s.open()
  assert.deepEqual([await s.password(again, 0), await s.password(again, 1), await again.secrets.passphrase('k1')], [SECRET, SECRET, 'KEY-PASS'])
})

test('버전 1의 키 암호를 묶어 다시 쓰지 못해도 그 암호는 쓴다', async () => {
  const s = setup()
  await s.v1()
  const old = await seal('KEY-PASS')
  edit(s.secrets, (f) => (f.entries['key:k1'] = old))
  const data = s.open({ cipher: { ...testCipher, encrypt: async () => Promise.reject(new Error('x')) } })
  assert.equal(await data.secrets.passphrase('k1'), 'KEY-PASS')
  assert.equal(s.backup(), true)
})

test('암호문을 다른 자리로 옮기면 없는 것으로 본다. 키 암호는 서버 비밀번호로 나가지 않는다', async () => {
  const s = setup()
  const data = s.open()
  const a = value(await data.servers.save(draft('a'))).id
  value(await data.secrets.rememberPassphrase('none', 'x', false))
  await data.idle()
  const { SecretStore } = await import('../../src/main/store/secrets')
  const store = new SecretStore(s.dir, testCipher)
  store.load(() => {})
  await store.set('key:k1', 'KEY-PASS')
  await store.set('key:k2', 'OTHER-PASS')
  const headless = await seal('HEADLESS')
  const sealed = s.read().entries

  const moved = async (slot: string, text: string): Promise<string | undefined> => {
    edit(s.secrets, (f) => (f.entries = { ...sealed, [slot]: text }))
    const again = s.open()
    return slot.startsWith('server:') ? s.password(again) : again.secrets.passphrase(slot.slice(4))
  }
  assert.equal(await moved(`server:${a}`, sealed['key:k1']!), undefined)
  assert.equal(await moved('key:k1', sealed['key:k2']!), undefined)
  assert.equal(await moved('key:k1', sealed[`server:${a}`]!), undefined)
  // 머리가 없는 글은 버전 1에서 온 자리만
  assert.equal(await moved(`server:${a}`, headless), undefined)
  assert.equal(await moved('key:k1', headless), undefined)
  assert.equal(await moved('key:k1', sealed['key:k1']!), 'KEY-PASS')
})

test('모양이 틀린 묶은 글은 던지지 않고 없는 것으로 본다', async () => {
  const s = setup()
  const data = s.open()
  const a = value(await data.servers.save(draft('a'))).id
  await data.idle()
  for (const text of ['{', 'null', '[1]', '["h",22,"u"]', '["h","22","u","p"]', '["h",22,"u",5]', '{"length":4}']) {
    const server = await seal(`\nto\n${text}`)
    const key = await seal(`\nkey\n${text}`)
    edit(s.secrets, (f) => (f.entries = { [`server:${a}`]: server, 'key:k1': key }))
    const again = s.open()
    assert.deepEqual([await s.password(again), await again.secrets.passphrase('k1')], [undefined, undefined], text)
  }
})

test('늦게 실패한 옛 풀기는 새로 저장한 비밀번호를 못 쓰게 하지 않는다', async () => {
  const s = setup()
  const [a] = await s.v1('a')
  let fail = (): void => {}
  let first = true
  const slow: Cipher = {
    ...testCipher,
    decrypt: (b) => {
      if (!first) return testCipher.decrypt(b)
      first = false
      return new Promise<string>((_, reject) => (fail = () => reject(new Error('denied'))))
    }
  }
  const data = s.open({ cipher: slow })
  const old = s.password(data)
  await new Promise((done) => setImmediate(done))
  value(await data.secrets.rememberPassword(a!, 'new', data.servers.get(a!)!))
  fail()
  assert.equal(await old, undefined)
  assert.deepEqual([await s.password(data), data.servers.list()[0]!.auth], ['new', { kind: 'password', saved: true }])
})

test('편집 저장이 실패하고 비밀번호를 되돌리지도 못하면, 다시 넣어야 한다고 말한다', async () => {
  const s = setup()
  let deny = false
  const problems: string[] = []
  const write: WriteText = async (handle, text) => {
    // 지우는 쓰기는 되고, 목록과 되돌리는 쓰기가 실패한다
    if (deny && (text.includes('"servers"') || text.includes('server:'))) throw Object.assign(new Error('x'), { code: 'ENOSPC' })
    await handle.writeFile(text)
  }
  const data = createData({ dir: s.dir, home: makeHome(), cipher: testCipher, report: (p) => problems.push(`${p.title} ${p.body}`), write })
  const a = value(await data.servers.save(draft('a')))
  deny = true
  const result = await data.servers.update(a.id, draft('a', { host: 'other.example', password: undefined }))
  assert.match(!result.ok ? result.message : '', /비밀번호를 다시 넣어야 해요/)
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /비밀번호를 다시 넣어야 해요/)
})

/** 부르는 차례마다 푸는 데 걸리는 시간이 다르다 */
const uneven = (...delays: number[]): Cipher => ({
  ...testCipher,
  decrypt: async (b) => {
    await sleep(delays.shift() ?? 0)
    return testCipher.decrypt(b)
  }
})

test('버전 1의 같은 비밀값을 한꺼번에 꺼내면, 늦게 푼 쪽도 받는다', async () => {
  const s = setup()
  await s.v1('a')
  const old = await seal('KEY-PASS')
  edit(s.secrets, (f) => (f.entries['key:k1'] = old))
  const data = s.open({ cipher: uneven(0, 40, 80) })
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => data.secrets.passphrase('k1'))), ['KEY-PASS', 'KEY-PASS', 'KEY-PASS'])
  await data.idle()
  assert.equal(await data.secrets.passphrase('k1'), 'KEY-PASS')

  // 연결 확인과 자동 연결이 겹칠 때
  const other = setup()
  await other.v1('a')
  const again = other.open({ cipher: uneven(0, 40, 80) })
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => other.password(again))), [SECRET, SECRET, SECRET])
  await again.idle()
  assert.deepEqual([await other.password(again), again.servers.list()[0]!.auth], [SECRET, { kind: 'password', saved: true }])
})

test('묶어서 unbound에서 빠진 자리에 머리 없는 암호문을 넣으면 받지 않는다', async () => {
  const s = setup()
  await s.v1('a')
  const headless = await seal('HEADLESS')
  edit(s.secrets, (f) => (f.entries['key:k1'] = headless))
  let data = s.open()
  assert.deepEqual([await s.password(data), await data.secrets.passphrase('k1')], [SECRET, 'HEADLESS'])
  await data.idle()
  const [server] = data.servers.list()
  edit(s.secrets, (f) => (f.entries = { [`server:${server!.id}`]: headless, 'key:k1': headless }))
  data = s.open()
  assert.deepEqual([await s.password(data), await data.secrets.passphrase('k1')], [undefined, undefined])
})

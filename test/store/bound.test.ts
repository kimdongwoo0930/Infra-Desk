// 저장한 서버 비밀번호는 보낼 곳과 묶인다. 버전 1 파일에서 올라오는 길
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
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

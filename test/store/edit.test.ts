// 서버 편집과 키 목록: 저장 순서, Tailscale 표시, 키 빼기
import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WriteText } from '../../src/main/store/jsonDoc'
import { createData } from '../../src/main/store/dataService'
import { testCipher } from '../../src/main/store/testCipher'
import type { Problem } from '../../src/shared/models/app'
import type { ServerDraft } from '../../src/shared/models/server'
import { makeHome, makeKey } from '../helpers/ssh-practice'
import { tempDir } from '../helpers/temp'

const SECRET = 'PW-edit-SECRET'
const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  assert.ok(result.ok, JSON.stringify(result))
  return result.value
}

const draft = (more: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web', groupId: 'default', host: '10.0.0.1', port: 22, user: 'u', auth: { kind: 'password', saved: false }, source: 'manual', ...more
})

function setup(write?: WriteText, dir = tempDir(), home = makeHome()) {
  const problems: Problem[] = []
  const open = (at = dir) => createData({ dir: at, home, cipher: testCipher, report: (p) => problems.push(p), write })
  return { dir, home, problems, open }
}

/** 그 폴더로 다시 켰을 때 저장한 비밀번호가 어느 곳에 나가는지 */
async function after(dir: string, home: string) {
  const data = createData({ dir, home, cipher: testCipher, report: () => {} })
  const server = data.servers.list()[0]!
  return { host: server.host, port: server.port, user: server.user, sent: await data.secrets.serverPassword(server.id, server), count: data.usage().passwordCount }
}

test('주소나 포트를 바꿔 저장했을 때만 다른 컴퓨터일 수 있다고 알린다. 저장하지 못하면 알리지 않는다', async () => {
  let deny = false
  const write: WriteText = async (handle, text) => {
    if (deny) throw Object.assign(new Error('x'), { code: 'EPERM' })
    await handle.writeFile(text)
  }
  const moved: string[] = []
  const data = createData({ dir: tempDir(), home: makeHome(), cipher: testCipher, report: () => {}, write, moved: (id) => moved.push(id) })
  const a = value(await data.servers.save(draft({ password: SECRET })))
  for (const same of [{ name: '새 이름' }, { user: 'other', password: SECRET }, { auth: { kind: 'agent' as const } }]) value(await data.servers.update(a.id, draft(same)))
  assert.deepEqual(moved, [])
  value(await data.servers.update(a.id, draft({ host: '10.0.0.2', password: SECRET })))
  value(await data.servers.update(a.id, draft({ host: '10.0.0.2', port: 2222, password: SECRET })))
  assert.deepEqual(moved, [a.id, a.id])
  deny = true
  assert.equal((await data.servers.update(a.id, draft({ host: '10.0.0.3', password: SECRET }))).ok, false)
  assert.equal(moved.length, 2)
})

test('바뀐 호스트 키를 신뢰해 저장하면 같은 주소의 옛 키 서버 모두를 알린다. 처음 신뢰와 같은 키는 알리지 않는다', async () => {
  let deny = false
  const write: WriteText = async (handle, text) => {
    if (deny) throw Object.assign(new Error('x'), { code: 'EPERM' })
    await handle.writeFile(text)
  }
  const moved: string[] = []
  const data = createData({ dir: tempDir(), home: makeHome(), cipher: testCipher, report: () => {}, write, moved: (id) => moved.push(id) })
  const add = async (name: string, host = '10.0.0.1') => value(await data.servers.save(draft({ name, host, auth: { kind: 'agent' } }))).id
  const a = await add('a')
  const b = await add('b')
  const elsewhere = await add('c', '10.0.0.9')
  const old = { type: 'ED25519', fingerprint: 'SHA256:old', trustedAt: 1 }
  for (const id of [a, b, elsewhere]) value(await data.servers.setHostKey(id, old))
  value(await data.servers.setHostKey(a, old))
  assert.deepEqual(moved, [])

  const fresh = { type: 'ECDSA P-256', fingerprint: 'SHA256:new', trustedAt: 2 }
  deny = true
  assert.equal((await data.servers.setHostKey(a, fresh)).ok, false)
  assert.deepEqual(moved, [])
  deny = false
  value(await data.servers.setHostKey(a, fresh))
  assert.deepEqual(moved, [a, b])
  value(await data.servers.setHostKey(a, fresh))
  assert.deepEqual(moved, [a, b])
})

test('주소를 바꾸는 저장 어디에서 꺼져도 "새 주소 + 옛 비밀번호"가 남지 않고, 목록을 못 쓰면 비밀번호가 돌아온다', async () => {
  for (const fresh of [undefined, 'new-password']) {
    let dir = ''
    let deny = false
    const copies: string[] = []
    const snapshot = (): void => {
      const copy = tempDir()
      cpSync(dir, copy, { recursive: true })
      copies.push(copy)
    }
    let watching = false
    const write: WriteText = async (handle, text) => {
      // 쓰기 직전의 폴더가 그때 앱이 꺼졌을 때 남는 것이다
      if (watching) snapshot()
      if (deny && text.includes('"servers"')) throw Object.assign(new Error('x'), { code: 'EPERM' })
      await handle.writeFile(text)
    }
    const s = setup(write)
    dir = s.dir
    const data = s.open()
    const a = value(await data.servers.save(draft({ password: SECRET })))
    const to = draft({ host: '10.0.0.2', ...(fresh && { password: fresh }) })

    deny = watching = true
    assert.equal((await data.servers.update(a.id, to)).ok, false)
    deny = watching = false
    assert.deepEqual([data.servers.get(a.id)!.host, await data.secrets.serverPassword(a.id, a)], ['10.0.0.1', SECRET])

    watching = true
    const saved = value(await data.servers.update(a.id, to))
    watching = false
    assert.deepEqual([saved.auth, await data.secrets.serverPassword(a.id, saved)], [{ kind: 'password', saved: fresh !== undefined }, fresh])
    assert.equal(await data.secrets.serverPassword(a.id, a), undefined, '옛 곳에는 새것도 주지 않는다')

    snapshot()
    assert.ok(copies.length >= 3)
    for (const copy of copies) {
      const left = await after(copy, s.home)
      if (left.host === '10.0.0.2') assert.ok(left.sent === undefined || left.sent === fresh, JSON.stringify(left))
      else assert.ok(left.sent === undefined || left.sent === SECRET, JSON.stringify(left))
    }
  }
})

test('이름·그룹만 바꾸면 비밀번호와 지문이 남고, 주소·포트·사용자·인증 방식은 각각 버릴 것을 버린다', async () => {
  const s = setup()
  const data = s.open()
  const group = value(await data.groups.create('집'))
  const hostKey = { type: 'ED25519', fingerprint: 'SHA256:x', trustedAt: 1 }
  const make = async (name: string) => value(await data.servers.save(draft({ name, password: SECRET }), hostKey))
  const stored = async (id: string) => data.secrets.serverPassword(id, data.servers.get(id)!)

  const a = await make('a')
  const b = await make('b')
  const renamed = value(await data.servers.update(a.id, draft({ name: ' 새 이름 ', groupId: group.id })))
  assert.deepEqual([renamed.name, renamed.groupId, renamed.order, renamed.hostKey, await stored(a.id)], ['새 이름', group.id, 0, hostKey, SECRET])
  assert.equal(data.servers.get(b.id)!.order, 0, '떠난 그룹은 번호를 다시 매긴다')

  for (const [name, change, keepsKey] of [['c', { host: '10.0.0.2' }, false], ['d', { port: 23 }, false], ['e', { user: 'v' }, true], ['f', { auth: { kind: 'tailscale-ssh' } }, true]] as const) {
    const server = await make(name)
    const next = value(await data.servers.update(server.id, draft({ name, ...change })))
    assert.deepEqual([next.hostKey !== undefined, await stored(server.id), next.source], [keepsKey, undefined, 'manual'], name)
  }
  // a와 b의 것만 남는다
  assert.equal(data.usage().passwordCount, 2)

  assert.equal((await data.servers.update(b.id, draft({ name: '새 이름' }))).ok, false, '다른 서버의 이름')
  assert.equal(value(await data.servers.update(b.id, draft({ name: 'B' }))).name, 'B', '자기 이름의 대소문자')
  assert.equal((await data.servers.update('gone', draft({ name: 'z' }))).ok, false)
  assert.equal((await data.servers.update(b.id, draft({ name: 'B', password: '' }))).ok, false)
  assert.equal((await data.servers.update(b.id, draft({ name: 'B', auth: { kind: 'key-path', path: '~/k' } }))).ok, false)
})

test('agent의 경로는 그 서버에 저장한 짝만 이어 쓴다', async () => {
  const data = setup().open()
  const auth = { kind: 'agent', identityAgent: '/tmp/a.sock', publicKey: '~/.ssh/a.pub' } as const
  const a = value(await data.servers.save(draft({ auth })))
  for (const wrong of [{ ...auth, publicKey: '~/.ssh/b.pub' }, { ...auth, identityAgent: '/tmp/b.sock' }, { kind: 'agent', publicKey: auth.publicKey }, { kind: 'agent' }] as const) {
    const result = await data.servers.update(a.id, draft({ auth: wrong }))
    assert.equal(!result.ok && result.code, 'not-offered', JSON.stringify(wrong))
  }
  assert.deepEqual(value(await data.servers.update(a.id, draft({ name: 'x', auth }))).auth, auth)
  // 짝을 버리려면 다른 인증으로 저장한 뒤에 고른다
  value(await data.servers.update(a.id, draft({ name: 'x', auth: { kind: 'tailscale-ssh' } })))
  assert.deepEqual(value(await data.servers.update(a.id, draft({ name: 'x', auth: { kind: 'agent' } }))).auth, { kind: 'agent' })
})

test('Tailscale 주소를 공유기 주소로 바꾸면 다시 읽어도 Tailscale 서버가 아니다. 되돌리면 다시 맞다', async () => {
  const s = setup()
  let data = s.open()
  const from = draft({ host: '100.64.1.2', source: 'tailscale', auth: { kind: 'tailscale-ssh' } })
  const a = value(await data.servers.save(from))
  const moved = value(await data.servers.update(a.id, { ...from, host: '192.168.0.10', source: 'manual' }))
  assert.deepEqual([moved.viaTailscale, moved.source], [false, 'tailscale'])
  await data.idle()
  data = s.open()
  assert.equal(data.servers.get(a.id)!.viaTailscale, false)
  assert.equal(value(await data.servers.update(a.id, from)).viaTailscale, true)
  await data.idle()
  assert.equal(s.open().servers.get(a.id)!.viaTailscale, true)
})

test('쓰는 서버가 있는 키는 빠지지 않는다. 뺀 키는 암호가 남지 않고 파일은 그대로다', async () => {
  const s = setup()
  const data = s.open()
  const key = makeKey()
  const locked = makeKey()
  const input = { savePassphrase: false, fixMode: false, moveToSsh: false }
  const first = value(await data.keys.add({ ...input, path: key.path, name: '첫 키' }))
  const second = value(await data.keys.add({ ...input, path: locked.path, name: '둘째' }))
  value(await data.secrets.rememberPassphrase(second.id, SECRET, true))

  assert.equal(value(await data.keys.rename(first.id, '  운영 키 ')).name, '운영 키')
  assert.equal((await data.keys.rename(first.id, '둘째')).ok, false)
  assert.equal((await data.keys.rename(first.id, ' ')).ok, false)
  assert.equal((await data.keys.rename(first.id, 'x'.repeat(100))).ok, false)
  assert.equal(value(await data.keys.rename(second.id, '둘째')).name, '둘째')

  const use = async (name: string) => value(await data.servers.save(draft({ name, auth: { kind: 'key', keyId: second.id } })))
  const users = [await use('web'), await use('db')]
  const refused = await data.keys.remove(second.id)
  assert.deepEqual(!refused.ok && [refused.code, 'servers' in refused && refused.servers], ['key-in-use', ['web', 'db']])
  assert.equal(await data.secrets.passphrase(second.id), SECRET)

  for (const server of users) value(await data.servers.remove(server.id))
  const before = readFileSync(locked.path)
  value(await data.keys.remove(second.id))
  assert.deepEqual(data.keys.list().map((k) => k.id), [first.id])
  assert.equal(await data.secrets.passphrase(second.id), undefined)
  assert.equal(data.usage().passphraseCount, 0)
  assert.ok(existsSync(locked.path) && readFileSync(locked.path).equals(before))
  assert.equal((await data.keys.remove(second.id)).ok, false)
})

test('키 목록을 저장하지 못하면 키 암호도 남는다', async () => {
  let deny = false
  const write: WriteText = async (handle, text) => {
    if (deny && text.includes('"keys"')) throw Object.assign(new Error('x'), { code: 'EPERM' })
    await handle.writeFile(text)
  }
  const data = setup(write).open()
  const key = value(await data.keys.add({ path: makeKey().path, name: 'k', savePassphrase: false, fixMode: false, moveToSsh: false }))
  value(await data.secrets.rememberPassphrase(key.id, SECRET, false))
  deny = true
  assert.equal((await data.keys.remove(key.id)).ok, false)
  assert.equal(data.keys.list().length, 1)
  assert.equal(await data.secrets.passphrase(key.id), SECRET)
})

test('[확인 없이 저장]으로 주소를 바꾸면 마지막으로 신뢰한 지문을 남기고, 새 지문을 신뢰하면 지운다', async () => {
  const s = setup()
  let data = s.open()
  const auth = { kind: 'tailscale-ssh' } as const
  const a = value(await data.servers.save(draft({ auth })))
  const key = { type: 'ED25519', fingerprint: 'SHA256:first' }
  value(await data.servers.setHostKey(a.id, key))
  const moved = value(await data.servers.update(a.id, draft({ auth, host: '10.0.0.2' })))
  assert.deepEqual([moved.hostKey, moved.previousKey], [undefined, key])
  // 신뢰하지 않은 채 또 바꿔도 처음 것
  value(await data.servers.update(a.id, draft({ auth, host: '10.0.0.3' })))
  await data.idle()
  data = s.open()
  assert.deepEqual(data.servers.get(a.id)!.previousKey, key)

  value(await data.servers.setHostKey(a.id, { type: 'ED25519', fingerprint: 'SHA256:second' }))
  assert.equal('previousKey' in data.servers.get(a.id)!, false)
  const again = value(await data.servers.update(a.id, draft({ auth, host: '10.0.0.4' }), { ...key, trustedAt: 1 }))
  assert.deepEqual([again.hostKey?.fingerprint, 'previousKey' in again], ['SHA256:first', false])
})

test('파일의 previousKey가 깨졌으면 그 칸만 버린다', async () => {
  const s = setup()
  const data = s.open()
  const a = value(await data.servers.save(draft({ auth: { kind: 'tailscale-ssh' } })))
  await data.idle()
  const path = join(s.dir, 'servers.json')
  const good = readFileSync(path, 'utf8')
  for (const previousKey of [5, null, {}, { type: 'ED25519' }, { type: '', fingerprint: 'x' }, []]) {
    const list = JSON.parse(good)
    list.servers[0].previousKey = previousKey
    writeFileSync(path, JSON.stringify(list))
    const server = s.open().servers.get(a.id)!
    assert.deepEqual([server.name, 'previousKey' in server], ['web', false], JSON.stringify(previousKey))
  }
})

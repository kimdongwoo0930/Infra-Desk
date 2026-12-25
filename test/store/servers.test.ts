import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Problem } from '../../src/main/store/jsonDoc'
import { serverDoc } from '../../src/main/store/serverData'
import type { ServerDraft } from '../../src/shared/models/server'
import * as rules from '../../src/shared/rules/serverRules'
import { tempDir } from '../helpers/temp'

function open(dir: string) {
  const problems: Problem[] = []
  const doc = serverDoc(dir)
  doc.load((p) => problems.push(p))
  return { doc, problems }
}

const draft: ServerDraft = {
  name: 'web',
  groupId: 'default',
  host: '10.0.0.1',
  port: 22,
  user: 'me',
  auth: { kind: 'agent' },
  source: 'manual'
}

test('처음에는 "기본" 그룹 하나와 서버 0대', () => {
  const { doc } = open(tempDir())
  assert.deepEqual(doc.data.servers, [])
  assert.deepEqual(doc.data.groups.map((g) => [g.name, g.isDefault]), [['기본', true]])
})

test('초안 검사', () => {
  const data = open(tempDir()).doc.data
  data.servers.push({ ...draft, auth: { kind: 'agent' }, id: 's', order: 0, viaTailscale: false })
  const code = (patch: Partial<ServerDraft>) =>
    rules.checkDraft(data, { ...draft, name: 'other', ...patch }, (id) => id === 'k')?.code
  assert.equal(code({}), undefined)
  assert.equal(code({ name: '  ' }), 'invalid-name')
  assert.equal(code({ name: 'x'.repeat(65) }), 'invalid-name')
  assert.equal(code({ name: ' WEB ' }), 'duplicate-name')
  assert.equal(code({ name: 'a\nb' }), 'invalid-name')
  assert.equal(code({ name: '__proto__' }), undefined)
  assert.equal(code({ host: 'a b' }), 'invalid-host')
  assert.equal(code({ host: 'x'.repeat(254) }), 'invalid-host')
  assert.equal(code({ user: '' }), 'invalid-user')
  assert.equal(code({ host: '-oProxyCommand=x' }), 'invalid-host')
  assert.equal(code({ user: '-l' }), 'invalid-user')
  assert.equal(code({ host: 'my-host', user: 'a-b' }), undefined)
  for (const port of [0, 65536, 1.5, Number.NaN]) assert.equal(code({ port }), 'invalid-port')
  assert.equal(code({ groupId: '__proto__' }), 'invalid-group')
  assert.equal(code({ auth: { kind: 'password', saved: false }, password: '' }), 'invalid-password')
  assert.equal(code({ auth: { kind: 'key', keyId: 'none' } }), 'invalid-key')
  assert.equal(code({ auth: { kind: 'key', keyId: 'k' } }), undefined)
})

test('그룹과 순서가 저장되고 다시 열어도 같다', async () => {
  const dir = tempDir()
  const { doc } = open(dir)
  const data = structuredClone(doc.data)
  assert.equal(rules.createGroup(data, ' OCI ', 'oci').ok, true)
  assert.equal(rules.createGroup(data, 'oci', 'x').ok, false)
  for (const [i, name] of ['a', 'b', 'c'].entries()) {
    data.servers.push({ ...draft, auth: { kind: 'agent' }, id: name, name, order: i, viaTailscale: false })
  }
  rules.moveServer(data, 'c', 'default', 0)
  rules.moveServer(data, 'b', 'oci', 0)
  rules.setCollapsed(data, 'oci', true)
  await doc.save(data)
  const after = open(dir).doc.data
  assert.deepEqual(rules.serversOf(after, 'default').map((s) => s.id), ['c', 'a'])
  assert.deepEqual(rules.serversOf(after, 'oci').map((s) => s.id), ['b'])
  assert.equal(after.groups[1]!.collapsed, true)

  rules.removeGroup(after, 'oci')
  assert.deepEqual(rules.serversOf(after, 'default').map((s) => s.id), ['c', 'a', 'b'])
  assert.equal(rules.removeGroup(after, 'default')!.code, 'default-group')
  rules.removeServer(after, 'c')
  assert.deepEqual(after.servers.map((s) => [s.id, s.order]).sort(), [['a', 0], ['b', 1]])
})

test('틀린 모양의 servers.json은 옮기고 알린다', () => {
  for (const content of [
    '{"version":1,"groups":[],"servers":[]}',
    '{"version":1,"groups":[{"id":"default","name":"기본","order":0,"isDefault":true,"collapsed":false}],"servers":[{"id":"a"}]}'
  ]) {
    const dir = tempDir()
    writeFileSync(join(dir, 'servers.json'), content)
    const { doc, problems } = open(dir)
    assert.equal(doc.state, 'moved')
    assert.equal(problems.length, 1)
    assert.ok(readdirSync(dir)[0]!.startsWith('servers.json.broken-'))
  }
})

test('Tailscale 주소는 100.64.0.0/10과 .ts.net만', () => {
  for (const host of ['100.64.0.0', '100.100.1.2', '100.127.255.255', 'box.tail1.ts.net', 'fd7a:115c:a1e0::1', '[FD7A:115C:A1E0:ab12::2]', '::ffff:100.64.0.1', 'Box.Tail1.TS.NET.']) {
    assert.equal(rules.isTailscaleName(host), true, host)
  }
  for (const host of ['100.63.255.255', 'fd7a:115c:a1e1::1', 'fd00::1', 'fd7a:115c:a1e0.example.com', '100.128.0.0', '100.1.2.3', '100.64.0.999', '100.64.example.com', 'ts.net.example.com']) {
    assert.equal(rules.isTailscaleName(host), false, host)
  }
})

test('저장된 viaTailscale은 읽을 때 주소로 다시 정한다. Tailscale에서 가져온 것은 적힌 값이 그렇다고 할 때 그대로', () => {
  const dir = tempDir()
  const server = (id: string, host: string, source: 'manual' | 'tailscale', viaTailscale: boolean) => ({
    ...draft, id, name: id, host, source, viaTailscale, auth: { kind: 'agent' }, order: 0
  })
  writeFileSync(
    join(dir, 'servers.json'),
    JSON.stringify({
      version: 1,
      groups: [{ id: 'default', name: '기본', order: 0, isDefault: true, collapsed: false }],
      servers: [
        server('a', '100.1.2.3', 'manual', true),
        server('b', '100.64.1.1', 'manual', false),
        server('c', 'mac-mini', 'tailscale', true),
        server('d', '192.168.0.10', 'tailscale', false)
      ]
    })
  )
  assert.deepEqual(open(dir).doc.data.servers.map((s) => s.viaTailscale), [false, true, true, false])
})

test('agent의 경로가 적혀 있는데 틀린 값이면 기본 agent로 바꾸지 않고 파일이 잘못된 것으로 본다', () => {
  for (const wrong of [{ identityAgent: 5 }, { identityAgent: '' }, { publicKey: null }]) {
    const dir = tempDir()
    const server = { ...draft, auth: { kind: 'agent', ...wrong }, id: 's', order: 0, viaTailscale: false }
    writeFileSync(join(dir, 'servers.json'), JSON.stringify({ version: 1, groups: [{ id: 'default', name: '기본', order: 0, isDefault: true, collapsed: false }], servers: [server] }))
    const { doc, problems } = open(dir)
    assert.deepEqual([doc.data.servers.length, problems.length > 0], [0, true], JSON.stringify(wrong))
  }
})

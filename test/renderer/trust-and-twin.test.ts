import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixField } from '../../src/renderer/src/features/check/fixField'
import { trustText } from '../../src/renderer/src/features/check/trustText'
import { agentPair, firstChanged, valuesOf } from '../../src/renderer/src/features/edit-server/diff'
import { twinNote } from '../../src/renderer/src/features/server-form/twin'
import type { CheckStep, ConnectionCheck, Server } from '../../src/shared/models'

const server = (more: Partial<Server> = {}): Server => ({
  id: 's1', name: 'web', groupId: 'g1', order: 0, host: 'Web.example', port: 22, user: 'opc', auth: { kind: 'password', saved: true }, source: 'manual', viaTailscale: false, ...more
})

test('지문을 묻는 첫 줄: 편집에서 전과 같음, 다름, 신뢰한 것이 없음', () => {
  const ask = (more: Partial<ConnectionCheck>) => trustText({ sameKey: ['p22'], ...more } as ConnectionCheck, '처음 연결하는 서버예요')
  assert.deepEqual(ask({ sameAsBefore: true }), { first: '전에 신뢰한 지문과 같아요', different: false, sameKey: undefined })
  assert.deepEqual(ask({ sameAsBefore: false }), { first: '전에 신뢰한 지문과 달라요', different: true, sameKey: ['p22'] })
  assert.deepEqual(ask({}), { first: '처음 연결하는 서버예요', different: false, sameKey: ['p22'] })
})

test('비밀번호가 틀린 뒤의 [입력 고치기]는 비밀번호 칸으로', () => {
  const failed = (more: Partial<CheckStep>): CheckStep => ({ id: 'auth', state: 'failed', ...more })
  assert.equal(fixField(failed({ fix: 'user', reason: 'password-rejected' }), 'password'), 'password')
  assert.equal(fixField(failed({ fix: 'method' }), 'password'), 'method')
  assert.equal(fixField(failed({ fix: 'user' }), 'tailscale-ssh'), 'user')
  assert.equal(fixField(failed({}), 'key'), 'key')
  assert.equal(fixField(failed({ id: 'port' }), 'key'), 'port')
})

test('확인을 그만두면 바꾼 첫 칸으로, 바꾼 것이 없으면 이름 칸으로', () => {
  const s = server()
  const first = (patch: Parameters<typeof valuesOf>[1]) => firstChanged(s, valuesOf(s, patch, 'k1'))
  assert.equal(first({ port: '2222', user: 'root' }), 'port')
  assert.equal(first({ user: 'root' }), 'user')
  assert.equal(first({ authKind: 'key' }), 'method')
  assert.equal(first({ password: 'x' }), 'password')
  assert.equal(first({ name: 'n', host: 'h' }), 'name')
  assert.equal(first({}), 'name')
})

test('주소·포트·사용자가 모두 같은 다른 서버가 있으면 알린다', () => {
  const others = [server({ name: 'heungkuk' })]
  const note = (host: string, port: string, user: string) => twinNote({ host, port, user }, others)
  assert.equal(note(' web.example. ', '22', 'opc '), 'heungkuk 서버와 접속 정보가 같아요')
  assert.equal(note('web.example', '2222', 'opc'), undefined)
  assert.equal(note('web.example', '22', 'root'), undefined)
  assert.equal(note('', '22', 'opc'), undefined)
  assert.equal(twinNote({ host: 'web.example', port: '22', user: 'opc' }, [...others, server({ name: 'b' })]), 'heungkuk 외 1대 서버와 접속 정보가 같아요')
})

test('ssh config에서 가져온 agent의 짝이 있는 서버', () => {
  assert.equal(agentPair({ kind: 'agent' }), undefined)
  assert.equal(agentPair({ kind: 'key', keyId: 'k' }), undefined)
  assert.ok(agentPair({ kind: 'agent', publicKey: '~/.ssh/w.pub' }))
  assert.ok(agentPair({ kind: 'agent', identityAgent: '~/a.sock' }))
})

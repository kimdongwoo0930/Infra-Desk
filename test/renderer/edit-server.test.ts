import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authFailureOf, changesOf, draftOf, modeOf, passwordNote, validateEdit, valuesOf, type EditPatch } from '../../src/renderer/src/features/edit-server/diff'
import { usedText } from '../../src/renderer/src/features/settings/keyUse'
import { addressParts, formatAddress } from '../../src/renderer/src/lib/address'
import { statusLabel } from '../../src/renderer/src/lib/statusText'
import type { Server, ServerAuth, ServerStatus } from '../../src/shared/models'

const server = (auth: ServerAuth = { kind: 'key', keyId: 'k1' }): Server => ({
  id: 's1',
  name: 'oci-db',
  groupId: 'g1',
  order: 0,
  host: '10.0.0.5',
  port: 22,
  user: 'opc',
  auth,
  source: 'manual',
  viaTailscale: false
})

const mode = (patch: EditPatch, auth?: ServerAuth) => modeOf(changesOf(server(auth), valuesOf(server(auth), patch, 'k1')))

test('바꾼 것에 따라 버튼이 갈린다', () => {
  assert.equal(mode({}), 'none')
  assert.equal(mode({ name: ' oci-db ' }), 'none')
  assert.equal(mode({ name: 'db' }), 'simple')
  assert.equal(mode({ groupId: 'g2' }), 'simple')
  for (const patch of [{ host: '10.0.0.6' }, { port: '2222' }, { user: 'ubuntu' }, { keyId: 'k2' }, { authKind: 'agent' as const }]) {
    assert.equal(mode(patch), 'connection', JSON.stringify(patch))
  }
  assert.equal(mode({ password: 'new' }, { kind: 'password', saved: true }), 'connection')
  // 비밀번호 방식이 아니면 남아 있는 글은 보내지 않는다
  assert.equal(mode({ password: 'left' }), 'none')
  assert.equal(draftOf(server(), valuesOf(server(), { password: 'left' })).password, undefined)
})

test('비밀번호는 새로 적었을 때만 보낸다', () => {
  const saved = server({ kind: 'password', saved: true })
  assert.equal('password' in draftOf(saved, valuesOf(saved, { name: 'db' })), false)
  assert.equal(draftOf(saved, valuesOf(saved, { password: 'new' })).password, 'new')
})

test('저장한 비밀번호의 안내: 주소·포트·사용자를 바꾸면 다시 넣는다', () => {
  const saved = server({ kind: 'password', saved: true })
  const note = (patch: EditPatch) => passwordNote(saved, valuesOf(saved, patch))
  assert.equal(note({}), '저장돼 있어요 · 바꿀 때만 넣어요')
  assert.equal(note({ name: 'db' }), '저장돼 있어요 · 바꿀 때만 넣어요')
  for (const patch of [{ host: 'h' }, { port: '23' }, { user: 'u' }]) assert.equal(note(patch), '접속 정보가 바뀌어서 다시 넣어야 해요')
  assert.equal(passwordNote(server({ kind: 'password', saved: false }), valuesOf(saved, {})), undefined)
  assert.equal(passwordNote(server(), valuesOf(server(), { authKind: 'password' })), undefined)
})

test('ssh config에서 온 agent의 짝은 그대로 보낸다', () => {
  const auth: ServerAuth = { kind: 'agent', identityAgent: '/tmp/a.sock', publicKey: '/tmp/k.pub' }
  const pinned = server(auth)
  assert.deepEqual(draftOf(pinned, valuesOf(pinned, { port: '2222' })).auth, auth)
  assert.deepEqual(draftOf(server(), valuesOf(server(), { authKind: 'agent' })).auth, { kind: 'agent' })
})

test('편집의 입력 검사: 자기 이름은 겹침이 아니다', () => {
  const others = [{ name: 'web' }]
  assert.deepEqual(validateEdit(valuesOf(server(), {}), others), {})
  assert.equal(validateEdit(valuesOf(server(), { name: ' WEB ' }), others).name, '같은 이름의 서버가 있어요')
  const bad = validateEdit(valuesOf(server(), { name: ' ', host: 'a b', user: '', port: '0', authKind: 'key', keyId: '' }), others)
  assert.deepEqual(Object.keys(bad).sort(), ['host', 'key', 'name', 'port', 'user'])
})

test('[인증 재설정]의 포커스: 인증 칸, Tailscale SSH는 사용자', () => {
  const failed: ServerStatus = { kind: 'auth-failed', since: 0, reason: 'auth', detail: '받아주지 않았어요.', hints: [] }
  assert.equal(authFailureOf(server(), failed)?.field, 'key')
  assert.equal(authFailureOf(server(), failed)?.detail, '받아주지 않았어요')
  assert.equal(authFailureOf(server({ kind: 'password', saved: true }), failed)?.field, 'password')
  assert.equal(authFailureOf(server({ kind: 'tailscale-ssh' }), failed)?.field, 'user')
  assert.equal(authFailureOf(server(), { kind: 'connected', since: 0 }), null)
})

test('주소: 22번은 빼고, IPv6에 포트를 붙일 때만 대괄호', () => {
  assert.equal(formatAddress('10.0.0.5', 22), '10.0.0.5')
  assert.equal(formatAddress('10.0.0.5', 2222), '10.0.0.5:2222')
  assert.equal(formatAddress('::1', 22), '::1')
  assert.equal(formatAddress('::1', 2222), '[::1]:2222')
  assert.equal(formatAddress('host', Number.NaN), 'host')
  assert.deepEqual(addressParts('::1', 2222), ['[::1]', ':2222'])
})

test('지문 막힘: 취소한 키와 깨진 지문만', () => {
  const changed = (reason: 'revoked' | 'stored-broken' | 'changed-app' | 'changed-known'): ServerStatus => ({ kind: 'key-changed', since: 0, reason, detail: 'd' })
  for (const reason of ['revoked', 'stored-broken'] as const) assert.equal(statusLabel('key-changed', changed(reason)), '지문 막힘')
  for (const reason of ['changed-app', 'changed-known'] as const) assert.equal(statusLabel('key-changed', changed(reason)), '지문 바뀜')
  assert.equal(statusLabel('checking', changed('revoked')), '확인 중')
})

test('키를 쓰는 곳', () => {
  assert.equal(usedText(['테스트서버', 'b']), '테스트서버 외 1대가 쓰고 있어요')
  assert.equal(usedText(['테스트서버']), '테스트서버가 쓰고 있어요')
  assert.equal(usedText(['discord-bot']), 'discord-bot 서버가 쓰고 있어요')
})

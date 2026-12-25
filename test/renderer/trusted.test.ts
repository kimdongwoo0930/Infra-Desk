// 이 탭에서 방금 신뢰한 지문은 다시 묻지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trustedBefore, trustedIn } from '../../src/renderer/src/features/check/trusted'
import type { ConnectionCheck } from '../../src/shared/models/check'

const asked = (patch: { host?: string; port?: number; fingerprint?: string; result?: ConnectionCheck['result'] } = {}): ConnectionCheck => ({
  id: 'c1',
  draft: { name: 'sample', host: patch.host ?? 'sample.test', port: patch.port ?? 22, user: 'me', groupId: 'g1', source: 'manual', auth: { kind: 'password', saved: false } },
  steps: [],
  hostKey: { type: 'ssh-ed25519', fingerprint: patch.fingerprint ?? 'SHA256:aaa' },
  result: patch.result ?? 'needs-trust'
})

test('같은 주소·포트에서 같은 지문이면 다시 묻지 않는다', () => {
  const trusted = trustedIn(asked())
  assert.equal(trustedBefore(trusted, asked()), true)
  assert.equal(trustedBefore(trusted, asked({ host: 'SAMPLE.test' })), true)
})

test('주소·포트·키가 하나라도 다르면 다시 묻는다', () => {
  const trusted = trustedIn(asked())
  for (const other of [{ host: 'other.test' }, { port: 2222 }, { fingerprint: 'SHA256:bbb' }])
    assert.equal(trustedBefore(trusted, asked(other)), false, JSON.stringify(other))
})

test('신뢰한 적이 없거나 지문을 묻는 확인이 아니면 대신 누르지 않는다', () => {
  assert.equal(trustedBefore(undefined, asked()), false)
  assert.equal(trustedBefore(trustedIn(asked()), asked({ result: 'running' })), false)
})

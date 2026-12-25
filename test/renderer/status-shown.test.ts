// 이 컴퓨터의 네트워크가 끊긴 동안의 표시
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shownKind } from '../../src/renderer/src/lib/shownKind'

test('네트워크가 끊긴 동안 "연결됨"은 "확인 중"으로 보이고 나머지는 그대로', () => {
  assert.equal(shownKind('connected', false), 'checking')
  assert.equal(shownKind('connected', true), 'connected')
  for (const kind of ['unreachable', 'auth-failed', 'key-changed', 'input-needed', 'unknown', 'tailscale-off'] as const) {
    assert.equal(shownKind(kind, false), kind)
  }
})

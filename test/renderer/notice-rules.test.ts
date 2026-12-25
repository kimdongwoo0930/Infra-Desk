// 상태가 바뀐 것을 알릴지
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judge, type Seen } from '../../src/renderer/src/stores/noticeRules'
import type { ServerStatus } from '../../src/shared/models/status'

const connected: ServerStatus = { kind: 'connected', since: 0 }
const down: ServerStatus = { kind: 'unreachable', since: 0, reason: 'timeout', detail: '', hints: [] }
const offline: ServerStatus = { kind: 'unreachable', since: 0, reason: 'offline', detail: '', hints: [] }
const auth: ServerStatus = { kind: 'auth-failed', since: 0, reason: 'auth', detail: '', hints: [] }
const changed: ServerStatus = { kind: 'key-changed', since: 0, reason: 'changed-app', detail: '' }

/** 차례로 온 상태 가운데 알리는 것 */
function told(...statuses: ServerStatus[]): string[] {
  let seen: Seen = {}
  return statuses.flatMap((status) => {
    const verdict = judge(seen, status)
    seen = verdict.seen
    return verdict.tell ? [status.kind] : []
  })
}

test('켠 뒤 첫 결과는 알리지 않는다. 바뀐 지문은 알린다', () => {
  for (const first of [connected, down, auth]) assert.deepEqual(told(first), [])
  assert.deepEqual(told(changed), ['key-changed'])
  assert.deepEqual(told(connected, down, down, connected, auth), ['unreachable', 'connected', 'auth-failed'])
})

test('확인 중, 입력 필요는 바뀐 것으로 치지 않는다', () => {
  assert.deepEqual(told(connected, { kind: 'checking' }, connected, { kind: 'input-needed', need: 'password' }, { kind: 'trust-needed' }, connected), [])
})

test('내 네트워크가 끊긴 것과 거기서 돌아온 것은 알리지 않는다. 돌아왔는데 서버가 안 되면 알린다', () => {
  assert.deepEqual(told(connected, offline, connected), [])
  assert.deepEqual(told(down, offline, connected), [])
  assert.deepEqual(told(offline, connected), [])
  assert.deepEqual(told(connected, offline, down), ['unreachable'])
  assert.deepEqual(told(connected, down, offline, down), ['unreachable'])
  assert.deepEqual(told(connected, offline, connected, down), ['unreachable'])
})

test('거듭 끊기던 서버가 다시 붙으면 앞의 알림은 바로 거두고, 돌아왔다는 말은 오래 붙어 있은 뒤에. 또 끊기면 다시 알린다', () => {
  const unsteady: ServerStatus = { kind: 'connected', since: 0, unsteady: true }
  assert.deepEqual(told(connected, down, unsteady, connected), ['unreachable', 'connected'])
  assert.deepEqual(told(connected, down, unsteady, down, down, unsteady, connected), ['unreachable', 'unreachable', 'connected'])
  assert.deepEqual(told(connected, down, connected), ['unreachable', 'connected'])
  const noted = judge(judge({}, connected).seen, down).seen
  assert.ok(!judge(noted, unsteady).holds)
  assert.equal(judge(noted, down).holds, true)
  assert.ok(!judge(noted, connected).holds)
})

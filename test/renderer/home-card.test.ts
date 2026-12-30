// 홈의 카드가 상태마다 무엇을 보이는지
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardView } from '../../src/renderer/src/features/home/cardModel'
import { osTextFor } from '../../src/shared/config/os'
import type { HomeCard } from '../../src/shared/models/overview'
import type { ServerStatus } from '../../src/shared/models/status'

const server = { host: '10.0.0.1', auth: { kind: 'agent' as const } }
const NOW = new Date(2026, 11, 31, 16, 0).getTime()
const since = new Date(2026, 11, 31, 14, 20).getTime()
const read: HomeCard = { readAt: since - 60_000, lastHour: [] }
const view = (status: ServerStatus, card: HomeCard | undefined = read, online = true) => cardView(server, status, online, card, osTextFor('mac'), NOW)
const off = (status: ServerStatus) => {
  const found = view(status)
  assert.equal(found.state, 'off')
  return found as Extract<typeof found, { state: 'off' }>
}
const failed = { since, detail: '까닭', hints: [] }

test('연결됨은 값을 보이고, 처음 읽는 중은 고스트', () => {
  const connected: ServerStatus = { kind: 'connected', since }
  assert.equal(view(connected).state, 'live')
  assert.equal(view(connected, { lastHour: [] }).state, 'ghost')
  assert.equal(cardView(server, connected, true, undefined).state, 'ghost')
  assert.equal(view({ kind: 'checking' }).state, 'ghost')
})

test('연결이 안 된 것: 언제부터, 마지막 값, 버튼 하나는 상태 상자의 것', () => {
  const down = off({ kind: 'unreachable', ...failed, reason: 'timeout' } as ServerStatus)
  assert.deepEqual([down.line, down.note, down.lastAt, down.action?.label], ['응답 없음 · 14:20부터', undefined, read.readAt, '지금 다시 확인'])
  const auth = off({ kind: 'auth-failed', ...failed } as unknown as ServerStatus)
  assert.deepEqual([auth.note, auth.action?.label], ['서버는 켜져 있는데 로그인하지 못했어요', '인증 재설정'])
  const input = off({ kind: 'input-needed', since, need: 'passphrase' } as ServerStatus)
  assert.equal(input.action?.label, '키 암호 입력')
  const trust = off({ kind: 'trust-needed', since } as ServerStatus)
  assert.equal(trust.action?.label, '지문 확인')
  const changed = off({ kind: 'key-changed', since, reason: 'changed-app', detail: '전과 다른 키예요' } as ServerStatus)
  assert.deepEqual([changed.note, changed.action?.label], ['전과 다른 키예요', '바뀐 키 보기'])
  // 여기서 할 일이 없으면 버튼도 없다
  assert.equal(off({ kind: 'tailscale-off', since } as ServerStatus).action, undefined)
})

test('이 컴퓨터의 네트워크가 끊기면 연결돼 있던 것도 지금 값처럼 보이지 않는다', () => {
  const found = view({ kind: 'connected', since }, read, false)
  assert.equal(found.state, 'off')
  assert.equal(found.state === 'off' && found.action, undefined)
  assert.equal(found.state === 'off' && found.lastAt, read.readAt)
})

test('이 컴퓨터의 네트워크가 끊긴 동안에는 [지금 다시 확인]이 없고, 돌아오면 다시 있다', () => {
  const down = { kind: 'unreachable', ...failed, reason: 'timeout' } as ServerStatus
  const action = (online: boolean) => {
    const found = view(down, read, online)
    assert.equal(found.state, 'off')
    return found.state === 'off' ? found.action?.id : undefined
  }
  assert.deepEqual([action(false), action(true)], [undefined, 'recheck'])
})

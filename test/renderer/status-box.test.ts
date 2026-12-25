// 개요 위쪽의 상자: 상태마다 하나, 버튼과 주 버튼, 이유는 main이 준 글
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loginFailure } from '../../src/main/ssh/check/reasons'
import { clock, uptime } from '../../src/renderer/src/lib/format'
import { osTextFor } from '../../src/shared/config/os'
import { boxOf } from '../../src/renderer/src/features/overview/statusBox'
import { dayMs, hourMs, minuteMs } from '../../src/shared/config/time'
import type { ServerStatus } from '../../src/shared/models/status'

const password = { host: '192.168.0.31', auth: { kind: 'password', saved: true } as const }
const key = { host: '140.238.10.5', auth: { kind: 'key', keyId: 'k' } as const }
const why = { detail: 'main이 준 이유', hints: ['원인'], todo: ['할 일'] }

/** [버튼, 주 버튼, 꺼짐] */
const buttons = (status: ServerStatus, server: Parameters<typeof boxOf>[0] = key) =>
  boxOf(server, status)?.actions.map((a) => `${a.label}${a.primary ? '*' : ''}${a.disabled ? '(꺼짐)' : ''}`)

test('상태마다 버튼', () => {
  const at = Date.now()
  const cases: [ServerStatus, string[] | undefined, Parameters<typeof boxOf>[0]?][] = [
    [{ kind: 'connected', since: at }, undefined],
    [{ kind: 'checking' }, undefined],
    [{ kind: 'tailscale-off', since: at }, undefined],
    [{ kind: 'unreachable', since: at, reason: 'timeout', ...why }, ['지금 다시 확인*']],
    [{ kind: 'auth-failed', since: at, reason: 'auth', ...why }, ['인증 재설정(꺼짐)', '다시 확인*']],
    [{ kind: 'auth-failed', since: at, reason: 'auth', ...why, passwordRejected: true }, ['인증 재설정(꺼짐)', '비밀번호 다시 입력*', '다시 확인'], password],
    // 비밀번호로 로그인하는 서버가 아니면 넣을 곳이 없다
    [{ kind: 'auth-failed', since: at, reason: 'auth', ...why, passwordRejected: true }, ['인증 재설정(꺼짐)', '다시 확인*'], key],
    [{ kind: 'input-needed', need: 'password' }, ['비밀번호 입력*']],
    [{ kind: 'input-needed', need: 'passphrase' }, ['키 암호 입력*']],
    [{ kind: 'input-needed', need: 'browser-login' }, ['브라우저에서 로그인*']],
    [{ kind: 'input-needed', need: 'agent' }, ['다시 확인*']],
    [{ kind: 'trust-needed' }, ['지문 확인*']],
    [{ kind: 'key-changed', since: at, reason: 'changed-app', detail: 'd' }, ['다시 확인', '바뀐 키 보기*']],
    [{ kind: 'key-changed', since: at, reason: 'changed-known', detail: 'd' }, ['다시 확인', '바뀐 키 보기*']],
    [{ kind: 'key-changed', since: at, reason: 'revoked', detail: 'd' }, ['다시 확인*']],
    [{ kind: 'key-changed', since: at, reason: 'stored-broken', detail: 'd' }, ['다시 확인*']],
    [{ kind: 'key-changed', since: at, reason: 'changed-while-trusting', detail: 'd' }, ['다시 확인*']],
    [{ kind: 'unknown' }, ['연결 확인*']]
  ]
  for (const [status, expected, server] of cases) {
    assert.deepEqual(buttons(status, server), expected, status.kind)
    const primaries = boxOf(server ?? key, status)?.actions.filter((a) => a.primary).length
    assert.ok(primaries === undefined || primaries === 1, status.kind)
  }
  // agent의 [다시 확인]은 묻지 않는 연결
  assert.equal(boxOf(key, { kind: 'input-needed', need: 'agent' })?.actions[0]?.id, 'recheck')
})

test('실패의 글은 main이 준 것 그대로이고 같은 말이 두 번 나오지 않는다', () => {
  const at = Date.now()
  for (const status of [
    { kind: 'unreachable', since: at, reason: 'refused', ...why },
    { kind: 'auth-failed', since: at, reason: 'auth', ...why }
  ] as ServerStatus[]) {
    const box = boxOf(key, status)!
    assert.deepEqual([box.detail, box.hints, box.todo], [why.detail, why.hints, why.todo])
    const all = [box.title, box.detail, ...box.groups.flatMap((g) => g.reasons), ...box.hints, ...box.todo]
    assert.equal(new Set(all).size, all.length)
  }
  assert.equal(boxOf(key, { kind: 'unreachable', since: at, reason: 'timeout', ...why })!.title, `${clock(at)}부터 응답이 없어요`)
})

test('서버가 받는 로그인 방식은 받는 것만 한 줄', () => {
  const todo = (methods: string[]) => loginFailure('not-accepted', methods, { kind: 'key', seconds: 4 }).todo
  assert.deepEqual(todo(['publickey', 'password']), ['이 서버가 받는 로그인 방식: 키 파일, ssh-agent, 비밀번호'])
  assert.deepEqual(todo(['keyboard-interactive']), ['이 서버가 받는 로그인 방식: 비밀번호'])
  assert.deepEqual(todo(['publickey']), ['이 서버가 받는 로그인 방식: 키 파일, ssh-agent'])
  assert.deepEqual(todo(['hostbased']), ['서버의 SSH 설정(sshd_config)에서 허용한 로그인 방식을 확인해 주세요'])
})

test('업타임은 켜진 시각에서 계산한다', () => {
  const now = Date.now()
  assert.deepEqual(
    [0, 59 * minuteMs, hourMs, dayMs - 1, dayMs, 9 * dayMs + hourMs].map((ago) => uptime(now - ago, now)),
    ['업타임 1분', '업타임 59분', '업타임 1시간', '업타임 23시간', '업타임 1일', '업타임 9일']
  )
})

test('키체인이 답하지 않으면 [다시 확인] 하나이고, Windows에서는 키체인이라고 하지 않는다', () => {
  const status: ServerStatus = { kind: 'input-needed', need: 'keychain' }
  assert.deepEqual(buttons(status), ['다시 확인*'])
  assert.equal(boxOf(key, status)?.actions[0]?.id, 'recheck')
  assert.match(boxOf(key, status)!.title, /키체인/)
  assert.doesNotMatch(JSON.stringify(boxOf(key, status, osTextFor('windows'))), /키체인/)
})

test('"지문 바뀜": 전과 다른 키만 이유 묶음이 있고, 나머지는 main의 글이 그대로 보인다', () => {
  const at = Date.now()
  const changed = boxOf(key, { kind: 'key-changed', since: at, reason: 'changed-known', detail: 'd' })!
  assert.deepEqual([changed.title, changed.detail], ['d', ''])
  assert.deepEqual(changed.groups.map((g) => g.title), ['새 키를 신뢰해도 되는 때', '신뢰하면 안 되는 때'])
  for (const reason of ['revoked', 'stored-broken', 'changed-while-trusting'] as const) {
    const box = boxOf(key, { kind: 'key-changed', since: at, reason, detail: why.detail, todo: why.todo })!
    assert.deepEqual([box.title, box.detail, box.groups, box.actions[0]?.id], [why.detail, why.todo[0], [], 'recheck'], reason)
  }
})

test('ssh-agent의 "입력 필요"는 승인을 받지 못한 것과 횟수를 다 쓴 것을 다르게 말한다', () => {
  const unapproved = boxOf(key, { kind: 'input-needed', need: 'agent' })!
  const spent = boxOf(key, { kind: 'input-needed', need: 'agent', limit: { signs: 3, minutes: 10 } })!
  assert.match(unapproved.detail, /승인을 받지 못했어요/)
  assert.match(spent.detail, /10분에 3번/)
  assert.deepEqual([unapproved, spent].map((box) => box.actions[0]!.id), ['recheck', 'recheck'])
})

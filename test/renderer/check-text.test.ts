// 연결 확인의 글. 인증 실패의 제목은 main이 찾은 원인 그대로다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_FAILURE, loginFailure, UNKNOWN_LOGIN_LINK } from '../../src/main/ssh/check/reasons'
import { announce, changeGroups, failureText } from '../../src/renderer/src/features/check/text'
import type { CheckStep, ConnectionCheck } from '../../src/shared/models/check'

const failed = (detail: string): CheckStep => ({ id: 'auth', state: 'failed', detail })
const password = { kind: 'password' as const, seconds: 4 }
const key = { kind: 'key' as const, seconds: 4 }

test('인증 실패의 제목은 진짜 원인이고 같은 말이 두 줄이 되지 않는다', () => {
  const cases: [string, string][] = [
    [loginFailure('not-accepted', [], password).detail, '이 서버는 비밀번호 로그인을 받지 않아요'],
    [loginFailure('timeout', [], password).detail, '4초 안에 로그인이 끝나지 않았어요'],
    [loginFailure('not-accepted', [], key).detail, '이 서버는 키 로그인을 받지 않아요'],
    [AGENT_FAILURE.missing('mac').detail, 'ssh-agent를 찾지 못했어요'],
    [AGENT_FAILURE.empty.detail, 'ssh-agent에 등록된 키가 없어요'],
    [UNKNOWN_LOGIN_LINK.detail, '서버가 브라우저 확인을 요청했는데 주소를 알아볼 수 없어요'],
    // 진짜 거절
    [loginFailure('denied', [], password).detail, '비밀번호나 사용자 이름이 맞지 않아요']
  ]
  for (const [detail, title] of cases) {
    assert.deepEqual(failureText(failed(detail)), { title, detail: '' })
    const check = { steps: [failed(detail)], result: 'failed' } as ConnectionCheck
    assert.equal(announce(check), `1단계 인증 실패 · ${title}`)
  }
})

test('키 파일을 읽지 못한 글은 원인과 경로로 나눈다', () => {
  assert.deepEqual(failureText(failed('키 파일이 없어요 · ~/.ssh/a · b')), { title: '키 파일이 없어요', detail: '~/.ssh/a · b' })
})

test('바뀐 키의 이유는 신뢰해도 되는 때와 안 되는 때 두 묶음이다', () => {
  const other = '다른 네트워크에 있어서 같은 주소의 다른 기기가 답했을 때'
  const back = `${other}. 원래 네트워크로 돌아가면 저절로 다시 연결돼요`
  const [ok, bad] = changeGroups('140.238.10.5', true)
  assert.deepEqual(ok, { title: '새 키를 신뢰해도 되는 때', reasons: ['내가 이 서버를 다시 설치했거나 새로 만들었을 때'] })
  assert.deepEqual(bad, {
    title: '신뢰하면 안 되는 때',
    danger: true,
    reasons: ['주소가 다른 사람의 서버로 넘어갔을 때', '누군가 연결을 가로채고 있을 때']
  })
  for (const host of ['192.168.0.31', '10.0.0.2', '172.16.0.1', '172.31.255.1', 'macmini.local']) {
    assert.equal(changeGroups(host, true)[1]!.reasons[0], back, host)
    // 서버 추가는 아직 저장하지 않아서 저절로 다시 연결하지 않는다
    assert.equal(changeGroups(host, false)[1]!.reasons[0], other, host)
  }
  for (const host of ['140.238.10.5', '172.32.0.1', '10.example.com', 'box.tail1.ts.net', '100.64.0.1']) {
    assert.ok(!changeGroups(host, true)[1]!.reasons.some((r) => r.startsWith(other)), host)
  }
})

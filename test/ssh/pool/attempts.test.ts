// 연결해 본 것의 기록: 글은 상태의 글, 새것부터, 서버마다 정한 수까지
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attemptsKept } from '../../../src/main/config/ssh'
import { createAttempts } from '../../../src/main/ssh/pool/attempts'
import { PASSWORD } from '../../helpers/ssh-auth'
import { server, setup, until } from '../../helpers/pool'

test('결과만 적고 새것부터, 같은 것은 묶고, 정한 줄 수까지. 지우면 없다', () => {
  const changed: string[] = []
  let at = 0
  const attempts = createAttempts((id) => void changed.push(id), () => ++at)
  attempts.record('a', undefined)
  attempts.record('a', { kind: 'checking' })
  attempts.record('a', { kind: 'unreachable', since: 0, reason: 'refused', detail: '포트가 닫혀 있어요', hints: [] })
  attempts.record('a', { kind: 'connected', since: 0 })
  attempts.record('a', { kind: 'input-needed', need: 'password' })
  assert.deepEqual(attempts.get('a'), [
    { at: 3, since: 3, count: 1, ok: false, text: '입력 필요' },
    { at: 2, since: 2, count: 1, ok: true, text: '연결됨' },
    { at: 1, since: 1, count: 1, ok: false, text: '포트가 닫혀 있어요' }
  ])
  assert.equal(changed.length, 3)
  for (let i = 0; i < 7; i++) attempts.record('a', { kind: 'connected', since: 0 })
  assert.deepEqual([attempts.get('a').length, attempts.get('a')[0]], [4, { at: 10, since: 4, count: 7, ok: true, text: '연결됨' }])
  // 글이 다르면 다른 줄. 줄이 정한 수를 넘지 않는다
  for (let i = 0; i < attemptsKept + 5; i++) attempts.record('a', { kind: 'unreachable', since: 0, reason: 'refused', detail: `까닭 ${i}`, hints: [] })
  assert.equal(attempts.get('a').length, attemptsKept)
  attempts.forget('a')
  assert.deepEqual(attempts.get('a'), [])
})

test('사용자의 확인과 저절로 한 연결이 적힌다', async (t) => {
  const practice = await server(t)
  const s = setup(t, [practice.port])
  const saved = await s.save(s.draft(practice.port, { password: PASSWORD }))
  await s.checkDone(s.recheck(saved.id))
  await s.is(saved.id, 'connected')
  assert.deepEqual(s.pool.attempts(saved.id).map((a) => [a.ok, a.text]), [[true, '연결됨']])
  // 끊기면 저절로 한 번 다시 연결한다
  for (const socket of practice.sockets) socket.destroy()
  await until(() => s.pool.attempts(saved.id)[0]?.count === 2, '다시 연결')
  assert.equal(s.pool.attempts(saved.id).length, 1)
  s.pool.closeAll()
})

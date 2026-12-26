// 터미널 화면의 규칙: 서버가 보내는 글, 다시 연결할 때, 열지 못한 까닭
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failureOf } from '../../src/renderer/src/features/terminal/failure'
import { resetModes, separator } from '../../src/renderer/src/features/terminal/reopen'
import { ignoreServerRequests } from '../../src/renderer/src/features/terminal/safety'

test('창 제목, 링크, 클립보드 요청은 읽고 버린다', () => {
  const taken = new Map<number, () => unknown>()
  ignoreServerRequests({ parser: { registerOscHandler: (code: number, run: () => boolean) => void taken.set(code, run) } } as never)
  assert.deepEqual([...taken.keys()], [0, 1, 2, 8, 52])
  for (const run of taken.values()) assert.equal(run(), true)
})

test('다시 연결할 때 커서를 옮기는 ?1049l은 쓰지 않는다', () => {
  assert.ok(resetModes.includes('\x1b[?47l'))
  assert.ok(!resetModes.includes('1049'))
  assert.match(separator('다시 연결 16:02'), /다시 연결 16:02/)
})

test('열지 못한 까닭은 개요의 말로, 답해야 하는 것은 개요로 보낸다', () => {
  const server = { host: '127.0.0.1', auth: { kind: 'password', saved: true } } as never
  assert.equal(failureOf(server, { ok: false, reason: 'refused' }).detail, '서버가 셸을 열어 주지 않았어요')
  const asks = failureOf(server, { ok: false, reason: 'connect', status: { kind: 'trust-needed' } as never })
  assert.deepEqual([asks.title, asks.overview], ['지문을 확인해야 연결돼요', true])
  const gone = failureOf(server, { ok: false, reason: 'connect', status: { kind: 'unreachable', since: Date.now(), detail: '포트가 닫혀 있어요', hints: [] } as never })
  assert.deepEqual([gone.detail, gone.overview], ['포트가 닫혀 있어요', false])
})

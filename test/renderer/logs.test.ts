// 화면의 로그 줄: 붙이기와 상한, 겹침, 찾기, 낱말의 색, 저장할 글
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { append, fileText, find, heldOf, pieces, receive, release } from '../../src/renderer/src/features/containers/logsModel'
import { overlapOf } from '../../src/shared/rules/logs'

const at = (n: number): string => `2027-01-01T10:00:00.${String(n).padStart(9, '0')}Z`

test('붙이기: 번호는 이어지고, 넘치면 오래된 것부터, 버린 줄의 표시는 새 줄로 세지 않는다', () => {
  const first = append([], [{ at: at(1), text: 'a' }, { at: at(2), text: 'b' }])
  assert.equal(first.added, 2)
  const next = append(first.rows, [{ text: '', skipped: 10 }, { at: at(3), text: 'c' }], undefined, 3)
  assert.equal(next.added, 1)
  assert.deepEqual(next.rows.map((r) => [r.seq, r.text]), [[2, 'b'], [3, ''], [4, 'c']])
  // 이어 받을 때 가진 줄은 붙지 않고, 붙을 것이 없으면 같은 배열
  const same = append(next.rows, [{ at: at(3), text: 'c' }], overlapOf(next.rows))
  assert.equal(same.rows, next.rows)
  assert.equal(same.added, 0)
})

test('찾기는 대소문자를 가리지 않고 한 줄에 여러 번', () => {
  const { rows } = append([], [{ text: 'Error error' }, { text: 'none' }, { text: 'ERRORS' }])
  assert.deepEqual(find(rows, 'error').found, [{ seq: 1, nth: 0 }, { seq: 1, nth: 1 }, { seq: 3, nth: 0 }])
  assert.deepEqual(find(rows, ''), { found: [], more: false })
})

test('색은 낱말에만, 찾은 것과 겹치면 둘 다', () => {
  assert.deepEqual(pieces('an ERROR, a WARN, WARNING, FATAL', '').filter((p) => p.tone).map((p) => [p.text, p.tone]), [['ERROR', 'danger'], ['WARN', 'warning'], ['WARNING', 'warning'], ['FATAL', 'danger']])
  assert.deepEqual(pieces('ERRORS error terror', ''), [{ text: 'ERRORS error terror' }])
  const both = pieces('x ERROR y', 'rro')
  assert.deepEqual(both.map((p) => p.text).join(''), 'x ERROR y')
  assert.deepEqual(both.filter((p) => p.found !== undefined), [{ text: 'RRO', tone: 'danger', found: 0 }])
})

test('저장할 글: 시각을 보이면 docker의 시각을 붙인다', () => {
  const { rows } = append([], [{ at: at(1), text: 'a' }, { text: '', skipped: 1240 }])
  assert.equal(fileText(rows, true), `${at(1)} a\n너무 빨라서 1,240줄을 건너뛰었어요\n`)
  assert.equal(fileText(rows, false), 'a\n너무 빨라서 1,240줄을 건너뛰었어요\n')
})

test('색칠과 찾은 것에는 상한이 있고, 전체는 새 줄의 것부터 남긴다', () => {
  const marked = pieces('ERROR '.repeat(600), 'e')
  assert.ok(marked.length < 200, String(marked.length))
  const rows = [1, 2, 3].map((seq) => ({ seq, text: 'e'.repeat(4000) }))
  const got = find(rows, 'e', 50)
  assert.equal(got.found.length, 50)
  assert.ok(got.more)
  assert.deepEqual(got.found.at(-1), { seq: 3, nth: 39 })
  assert.deepEqual(got.found[0], { seq: 2, nth: 30 })
})

test('위를 읽는 동안에는 보던 줄을 버리지 않고, 맨 아래로 가면 새 것으로 바꾼다', () => {
  const lines = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ at: at(from + i), text: String(from + i) }))
  const texts = (rows: readonly { text: string; skipped?: number }[]) => rows.map((row) => row.skipped !== undefined ? `-${row.skipped}` : row.text)
  let held = receive(heldOf(), lines(1, 4), undefined, false, 5).held
  // 상한까지는 뒤에 붙고, 넘는 것은 따로 모은다
  held = receive(held, lines(5, 3), undefined, true, 5).held
  assert.deepEqual([texts(held.rows), texts(held.later)], [['1', '2', '3', '4', '5'], ['6', '7']])
  held = receive(held, lines(8, 2), undefined, true, 5).held
  assert.deepEqual(texts(release(held, 5).rows), ['5', '6', '7', '8', '9'])
  const many = receive(held, lines(10, 20), undefined, true, 5)
  assert.equal(many.added, 20)
  assert.deepEqual(texts(many.held.rows), ['1', '2', '3', '4', '5'])
  assert.deepEqual(texts(release(many.held, 5).rows), ['-20', '26', '27', '28', '29'])
  assert.deepEqual(texts(receive(heldOf(), lines(1, 9), undefined, false, 5).held.rows), ['5', '6', '7', '8', '9'])
})

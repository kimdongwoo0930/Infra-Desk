// 다툼 창에 보이는 바뀐 곳
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffLines } from '../../src/renderer/src/features/editor/diff'

const LIMITS = { lines: 8, chars: 20, edits: 50 }
const marks = (before: string, after: string, limits = LIMITS): string[] =>
  diffLines(before, after, limits)!.lines.map((l) => `${{ same: ' ', added: '+', removed: '-' }[l.kind]}${l.text}`)

test('바뀐 줄과 앞뒤 한 줄', () => {
  const diff = diffLines('a\nb\nc\nd\ne', 'a\nb\nC\nd\ne', LIMITS)!
  assert.deepEqual(marks('a\nb\nc\nd\ne', 'a\nb\nC\nd\ne'), [' b', '-c', '+C', ' d'])
  assert.deepEqual([diff.from, diff.to, diff.more], [2, 4, 0])
})

test('여러 곳이 바뀌면 사이의 같은 줄은 같다고 보인다', () => {
  assert.deepEqual(marks('a\nb\nc\nd', 'A\nb\nc\nD'), ['-a', '+A', ' b', ' c', '-d', '+D'])
})

test('길면 앞부분만 보이고 남은 바뀐 줄을 센다', () => {
  const before = Array.from({ length: 30 }, (_, i) => `old${i}`).join('\n')
  const after = Array.from({ length: 30 }, (_, i) => `new${i}`).join('\n')
  const diff = diffLines(before, after, LIMITS)!
  assert.equal(diff.lines.length, 8)
  assert.equal(diff.more, 52)
})

test('줄바꿈만 다르면 null, 긴 줄은 자른다', () => {
  assert.equal(diffLines('a\r\nb', 'a\nb', LIMITS), null)
  assert.equal(diffLines('x', 'y'.repeat(100), LIMITS)!.lines.at(-1)!.text.length, 21)
})

test('더하기만, 빼기만, 빈 파일', () => {
  assert.deepEqual(marks('a\nc', 'a\nb\nc'), [' a', '+b', ' c'])
  assert.deepEqual(marks('a\nb\nc', 'a\nc'), [' a', '-b', ' c'])
  assert.deepEqual(marks('', 'x'), ['-', '+x'])
})

test('무작위 글에서 빼고 더한 것이 양쪽과 맞는다', () => {
  let seed = 7
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  for (let round = 0; round < 500; round++) {
    const make = (): string => Array.from({ length: random(12) + 1 }, () => 'abc'[random(3)]).join('\n')
    const [before, after] = [make(), make()]
    const diff = diffLines(before, after, { lines: 1000, chars: 100, edits: 100 })
    if (!diff) {
      assert.equal(before, after)
      continue
    }
    const side = (skip: string): string => diff.lines.filter((l) => l.kind !== skip).map((l) => l.text).join('\n')
    assert.ok(before.includes(side('added')), `${before} / ${after}`)
    assert.ok(after.includes(side('removed')), `${before} / ${after}`)
  }
})

test('상한을 넘게 다르거나 10만 줄이어도 곧 끝난다', () => {
  const before = Array.from({ length: 100_000 }, (_, i) => `a${i}`).join('\n')
  const after = Array.from({ length: 100_000 }, (_, i) => `b${i}`).join('\n')
  const started = Date.now()
  assert.equal(diffLines(before, after, { lines: 8, chars: 200, edits: 500 })!.more, 199_992)
  assert.ok(Date.now() - started < 5000, `${Date.now() - started}ms`)
})

test('끝의 줄바꿈 뒤는 줄로 치지 않는다', () => {
  assert.deepEqual(marks('a\nb\n', 'a\nB\n'), [' a', '-b', '+B'])
})

test('똑같아 보이는 이름: 사설·안 정해진 글자, 자리 글자, 맨 앞의 결합 글자를 드러낸다', async () => {
  const { revealed } = await import('../../src/shared/rules/text')
  assert.equal(revealed('a\uE000\uFFFC\u0378.txt'), 'a<U+E000><U+FFFC><U+0378>.txt')
  assert.equal(revealed('\u3099a/\u0301b'), '<U+3099>a/<U+0301>b')
  // 글자 뒤의 결합 글자와 그림 글자, 아랍 글자의 잇기는 그대로
  for (const name of ['e\u0301', '👩\u200D💻.md', '❤\uFE0F', 'می\u200Cروم', 'क\u094D\u200Dष']) assert.equal(revealed(name), name)
})

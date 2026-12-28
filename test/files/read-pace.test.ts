// 동시에 청하는 수를 고치는 것. 시계는 시험이 돌리고 답은 시험이 고른 차례로 보낸다(컴퓨터 빠르기와 상관없다)
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { readFile, type ReadLimits } from '../../src/main/ssh/files/read'
import type { Session } from '../../src/main/ssh/files/session'

const TEXT = Buffer.from('가나다라 line\n'.repeat(400))
const LIMITS: ReadLimits = { max: 1e6, ends: 1000, chunk: 64, parallel: 8, start: 2, queueLowMs: 15, queueHighMs: 40, ms: 1e9 }

interface Asked {
  go(short?: number): void
}

/** 요청을 쌓아 두고 turn이 고른 것을 보낸다. turn은 지난 시간(ms)을 돌려준다 */
async function read(t: TestContext, limits: ReadLimits, turn: (waiting: Asked[]) => number) {
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  const waiting: Asked[] = []
  const seen = { most: 0, asked: 0 }
  const attrs = { mode: 0o100644, size: TEXT.length, mtime: 1, uid: 1 }
  const session = {
    stat: async () => attrs,
    fstat: async () => attrs,
    openRead: async () => Buffer.from('h'),
    closeHandle: async () => {},
    read: (_handle: Buffer, buffer: Buffer, at: number, length: number, position: number) =>
      new Promise<number>((resolve) => {
        seen.asked++
        waiting.push({ go: (short = length) => resolve(TEXT.copy(buffer, at, position, Math.min(TEXT.length, position + Math.min(short, length)))) })
        seen.most = Math.max(seen.most, waiting.length)
      })
  } as unknown as Session
  let done = false
  const result = readFile(session, '/a', limits, new AbortController().signal).finally(() => (done = true))
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve))
    if (waiting.length) clock += turn(waiting)
  }
  t.mock.restoreAll()
  const { content } = (await result).file
  assert.ok(content.kind === 'whole')
  return { text: content.text, ...seen }
}

/** 씨앗이 같으면 늘 같은 차례 */
const random = (seed: number) => (below: number) => {
  seed = (Math.imul(seed, 48271) >>> 0) % 0x7fffffff || 1
  return seed % below
}

test('답 둘이 같은 순간에 오며 청하는 수가 줄어도 남은 조각을 마저 읽는다', async (t) => {
  for (const start of [1, 2, 3]) {
    let turns = 0
    const { text } = await read(t, { ...LIMITS, start }, (waiting) => {
      // 처음 하나만 빠르고, 그 뒤로는 있는 것이 한꺼번에 늦게 온다
      if (turns++ === 0) return (waiting.shift()!.go(), 1)
      const all = waiting.splice(0)
      queueMicrotask(() => all.forEach((asked) => asked.go()))
      return 60
    })
    assert.equal(text, TEXT.toString(), `start ${start}`)
  }
})

test('답이 오는 차례, 한꺼번에 오는 수, 늦음, 짧은 답을 섞어도 같은 글이 나온다', async (t) => {
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed)
    const { text } = await read(t, { ...LIMITS, start: 1 + next(8) }, (waiting) => {
      const took = [1, 2, 20, 60, 200][next(5)]!
      const picked = Array.from({ length: 1 + next(waiting.length) }, () => waiting.splice(next(waiting.length), 1)[0]).filter((asked) => asked !== undefined)
      const short = next(8) === 0
      queueMicrotask(() => picked.forEach((asked) => asked.go(short ? 1 + next(64) : undefined)))
      return took
    })
    assert.equal(text, TEXT.toString(), `seed ${seed}`)
  }
})

test('답이 빠르면 동시에 청하는 수를 늘리고, 밀리면 늘리지 않는다', async (t) => {
  const fast = await read(t, LIMITS, (waiting) => (waiting.splice(0).forEach((asked) => asked.go()), 5))
  assert.equal(fast.text, TEXT.toString())
  assert.ok(fast.most >= 5, String(fast.most))
  // 좁은 회선처럼 앞의 것이 끝나야 다음 답이 나간다
  const slow = await read(t, LIMITS, (waiting) => (waiting.shift()!.go(), 25))
  assert.equal(slow.text, TEXT.toString())
  assert.ok(slow.most <= 3, String(slow.most))
})

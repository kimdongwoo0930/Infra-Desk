// 줄을 화면의 칸으로. 서머타임과 날짜가 바뀌는 때도
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Line } from '../../src/main/monitoring/history/format'
import { createHistory } from '../../src/main/monitoring/history/store'
import { summarize } from '../../src/main/monitoring/history/summarize'
import { tempDir } from '../helpers/temp'

// 2026-11-01 02:00에 시계가 01:00으로 돌아간다
process.env['TZ'] = 'America/New_York'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = Date.UTC(2026, 5, 15, 12)
const every = (from: number, count: number, step = MIN, cpu = 10, intervalMin = 1): Line[] =>
  Array.from({ length: count }, (_, i) => ({ at: from + i * step, intervalMin, values: { cpu } }))

test('1h: 적은 그대로. 벌어진 곳과 끝은 "off"', () => {
  const lines = [...every(NOW - 50 * MIN, 3), { at: NOW - 40 * MIN, intervalMin: 1, values: {}, gap: 'down' as const }, ...every(NOW - 10 * MIN, 2)]
  const got = summarize(lines, '1h', NOW)
  assert.deepEqual(
    got.buckets.map((b) => b.gap ?? b.values!.cpu![0]),
    ['off', 10, 10, 10, 'off', 'down', 'off', 10, 10, 'off']
  )
  assert.deepEqual(summarize([], '1h', NOW).buckets.map((b) => b.gap), ['off'])
})

test('24h: 5분 평균. 7d: 1시간 평균과 최고. 잠깐 치솟은 것이 남는다', () => {
  const lines = every(NOW - 30 * MIN, 30)
  lines[7] = { at: lines[7]!.at, intervalMin: 1, values: { cpu: 20 }, cpuMax: 100 }
  const day = summarize(lines, '24h', NOW)
  assert.equal(day.stepMs, 5 * MIN)
  assert.equal(day.buckets.length, 288)
  assert.deepEqual(day.buckets.at(-5)!.values!.cpu, [12, 100])
  assert.equal(day.buckets[0]!.gap, 'off')
  const week = summarize(lines, '7d', NOW)
  assert.equal(week.buckets.length, 168)
  assert.equal(week.buckets.at(-1)!.values!.cpu![1], 100)
  assert.ok(week.buckets.at(-1)!.values!.cpu![0] < 11)
})

test('값이 없는 칸의 까닭, 값이 하나라도 있으면 값', () => {
  const gap = (at: number, why: 'down' | 'auth'): Line => ({ at, intervalMin: 1, values: {}, gap: why })
  const start = NOW - 10 * MIN
  const lines = [gap(start, 'down'), gap(start + MIN, 'auth'), gap(start + 2 * MIN, 'auth'), gap(start + 5 * MIN, 'down'), ...every(start + 6 * MIN, 1)]
  const buckets = summarize(lines, '24h', NOW).buckets.slice(-2)
  assert.deepEqual([buckets[0]!.gap, buckets[1]!.values!.cpu![0]], ['auth', 10])
})

test('간격 60분: 24h의 5분 칸이 "off"로 끊기지 않는다', () => {
  const got = summarize(every(NOW - 5 * HOUR, 6, HOUR, 10, 60), '24h', NOW)
  assert.ok(got.buckets.slice(-60).every((b) => b.values), String(got.buckets.slice(-60).filter((b) => !b.values).length))
  assert.equal(got.buckets[0]!.gap, 'off')
})

test('서머타임이 끝나는 밤(한 시간이 두 번): 칸과 파일이 빠지지 않는다', async () => {
  const end = Date.UTC(2026, 10, 1, 8, 0)
  const start = end - 5 * HOUR
  const history = createHistory({ dir: `${tempDir()}/monitoring`, keepDays: () => 7, report: () => assert.fail(), now: () => end })
  const id = '11111111-1111-4111-8111-111111111111'
  for (const line of every(start, 300)) await history.append(id, line)
  const lines = await history.read(id, start)
  assert.equal(lines.length, 300)
  assert.ok(summarize(lines, '24h', end).buckets.slice(-60).every((b) => b.values))
})

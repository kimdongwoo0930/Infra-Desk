// 모니터링 그래프의 계산. 서머타임과 달이 바뀌는 때도
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blanks, bucketTime, moved, nearest, niceMax, rateAxis, runs, stats, timeTicks } from '../../src/renderer/src/lib/chart'
import type { HistoryBucket } from '../../src/shared/models/overview'

process.env['TZ'] = 'America/New_York'

const MIN = 60_000
const HOUR = 60 * MIN
const T = Date.UTC(2026, 5, 15, 12)
const point = (at: number, cpu: number, top = cpu): HistoryBucket => ({ at, values: { cpu: [cpu, top] } })

test('선은 값이 없는 칸에서 끊고, 긴 기간은 칸의 가운데에 찍는다', () => {
  const axis = { from: T, to: T + 20 * MIN, stepMs: 5 * MIN }
  const buckets = [point(T, 1), point(T + 5 * MIN, 2), { at: T + 10 * MIN, gap: 'down' as const }, point(T + 15 * MIN, 3, 9)]
  assert.deepEqual(runs(buckets, 'cpu', axis).map((run) => run.map((p) => p.at - T)), [[2.5 * MIN, 7.5 * MIN], [17.5 * MIN]])
  assert.deepEqual(stats(buckets, 'cpu'), { avg: 2, top: 9 })
  assert.equal(stats(buckets, 'rx'), undefined)
})

test('빈 구간: 같은 까닭은 하나로, 첫 기록 앞은 칠하지 않는다', () => {
  const step = { from: T, to: T + 25 * MIN, stepMs: 5 * MIN }
  const buckets: HistoryBucket[] = [{ at: T }, { at: T + 5 * MIN, gap: 'off' }, { at: T + 10 * MIN, gap: 'off' }, { at: T + 15 * MIN, gap: 'auth' }, point(T + 20 * MIN, 1)]
  assert.deepEqual(blanks(buckets, step), [
    { from: T + 5 * MIN, to: T + 15 * MIN, gap: 'off' },
    { from: T + 15 * MIN, to: T + 20 * MIN, gap: 'auth' }
  ])
  // 1시간: 'off'는 마지막 줄에서 다음 줄의 앞까지, 까닭을 적은 줄은 그 앞의 시간
  const live = { from: T, to: T + 30 * MIN, stepMs: 0 }
  const lines: HistoryBucket[] = [point(T + MIN, 1), { at: T + MIN, gap: 'off' }, { at: T + 10 * MIN, gap: 'down' }, { at: T + 11 * MIN, gap: 'down' }, point(T + 12 * MIN, 1), { at: T + 12 * MIN, gap: 'off' }]
  assert.deepEqual(blanks(lines, live).map((b) => [b.gap, (b.from - T) / MIN, (b.to - T) / MIN]), [
    ['off', 1, 9],
    ['down', 9, 11],
    ['off', 12, 30]
  ])
})

test('커서: 가장 가까운 칸, 화살표는 끝에서 멈춘다', () => {
  const axis = { from: T, to: T + HOUR, stepMs: 0 }
  const buckets = [point(T, 1), point(T + 10 * MIN, 2)]
  assert.equal(nearest(buckets, T + 7 * MIN, axis), 1)
  assert.equal(nearest([], T, axis), undefined)
  assert.deepEqual([moved(undefined, -1, 3), moved(0, -1, 3), moved(1, 1, 3), moved(2, 1, 3), moved(undefined, 1, 0)], [2, 0, 2, 2, undefined])
})

test('세로축: 보기 좋은 수, 네트워크는 단위 하나', () => {
  assert.deepEqual([0, 1, 1.2, 3, 4.3, 7, 11, 250].map((n) => niceMax(n)), [1, 1, 2, 4, 6, 10, 20, 400])
  // 가장 작은 끝
  assert.equal(niceMax(3, 10), 10)
  assert.deepEqual(rateAxis(0), { max: 1024, size: 1024, unit: 'KB/s' })
  assert.deepEqual(rateAxis(4.3 * 1024 ** 2), { max: 6 * 1024 ** 2, size: 1024 ** 2, unit: 'MB/s' })
})

test('가로 눈금: 15분, 6시간(자정은 날짜), 하루. 서머타임이 끝나는 날과 달이 바뀌는 곳', () => {
  const local = (...args: [number, number, number, number?, number?]): number => new Date(...args).getTime()
  assert.deepEqual(timeTicks(local(2026, 5, 15, 15, 7), local(2026, 5, 15, 16, 7), '1h').map((t) => t.label), ['15:15', '15:30', '15:45', '16:00'])
  // 2026-11-01 02:00에 시계가 01:00으로 돌아간다(25시간인 날)
  const day = timeTicks(local(2026, 9, 31, 13), local(2026, 10, 1, 13), '24h')
  assert.deepEqual(day.map((t) => t.label), ['18:00', '11/1', '06:00', '12:00'])
  assert.equal(day[2]!.at - day[1]!.at, 7 * HOUR)
  const week = timeTicks(local(2026, 9, 28, 9), local(2026, 10, 4, 9), '7d')
  assert.deepEqual(week.map((t) => t.label), ['10/29', '10/30', '10/31', '11/1', '11/2', '11/3', '11/4'])
  assert.ok(week.every((t) => new Date(t.at).getHours() === 0))
  assert.equal(bucketTime(local(2026, 10, 24, 0), HOUR), '11/24 (화) 00:00~01:00')
  assert.equal(bucketTime(local(2026, 10, 24, 15, 52) + 5000, 0), '15:52:05')
})

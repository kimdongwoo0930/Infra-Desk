// 디스크가 늘어나는 빠르기와 첫 기록 앞의 칸
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Line } from '../../src/main/monitoring/history/format'
import { diskGrowth } from '../../src/main/monitoring/history/growth'
import { createHistory } from '../../src/main/monitoring/history/store'
import { summarize } from '../../src/main/monitoring/history/summarize'
import { historyView } from '../../src/main/monitoring/history/view'
import { tempDir } from '../helpers/temp'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const GB = 1024 ** 3
const NOW = Date.UTC(2026, 5, 15, 12)

/** 한 시간마다의 쓴 양(GB). at은 처음부터 몇 시간인지 */
const lines = (hours: number, used: (hour: number) => number, total = 200, mount = '/data'): Line[] =>
  Array.from({ length: hours + 1 }, (_, h) => ({ at: NOW - (hours - h) * HOUR, intervalMin: 1, values: {}, disks: [[mount, used(h) * GB, total * GB]] }))

const perDay = (found: ReturnType<typeof diskGrowth>): number | undefined => found && Math.round((found.bytesPerDay / GB) * 10) / 10

test('꾸준히 느는 것은 하루의 빠르기를 말하고, 3일치가 넘고 60일 안이면 가득 차는 날도', () => {
  const week = diskGrowth(lines(168, (h) => 100 + (h / 24) * 2))!
  assert.deepEqual([week.mount, perDay(week)], ['/data', 2])
  // 남은 86 GB를 하루 2 GB씩
  assert.equal(week.fullInDays, 43)
  const two = diskGrowth(lines(48, (h) => 180 + (h / 24) * 2))!
  assert.deepEqual([perDay(two), two.fullInDays], [2, undefined])
  assert.equal(diskGrowth(lines(168, (h) => 10 + h / 24))!.fullInDays, undefined)
  // 조금 흔들려도
  assert.equal(perDay(diskGrowth(lines(168, (h) => 100 + h / 24 + (h % 5) * 0.05))), 1)
})

test('말하지 않는 것: 하루가 안 되는 기록, 아주 조금, 줄기, 큰 파일 하나, 지웠다 쌓였다', () => {
  assert.equal(diskGrowth(lines(23, (h) => 100 + h)), undefined)
  assert.equal(diskGrowth(lines(168, (h) => 100 + (h / 24) * 0.05)), undefined)
  assert.equal(diskGrowth(lines(168, (h) => 100 - h / 24)), undefined)
  for (const at of [2, 30, 84, 150, 167]) assert.equal(diskGrowth(lines(168, (h) => (h < at ? 50 : 90))), undefined, `${at}`)
  // 하루치 기록에 한 번 올린 것
  assert.equal(diskGrowth(lines(24, (h) => (h < 12 ? 50 : 60))), undefined)
  // 날마다 쌓였다 지워진다
  assert.equal(diskGrowth(lines(168, (h) => 50 + (h % 24))), undefined)
  assert.equal(diskGrowth(lines(168, (h) => 50 + (h % 72) / 3)), undefined)
  // 올렸다가 지웠다
  assert.equal(diskGrowth(lines(168, (h) => (h > 60 && h < 90 ? 120 : 50))), undefined)
})

test('큰 파일을 올린 것을 빼고도 늘면 그만큼만. 여럿이면 먼저 차는 것', () => {
  assert.equal(perDay(diskGrowth(lines(168, (h) => 50 + h / 24 + (h < 80 ? 0 : 40)))), 1)
  const slow = lines(168, (h) => 10 + (h / 24) * 3, 1000, '/big')
  const full = lines(168, (h) => 90 + h / 24, 100, '/small')
  const both = slow.map((line, i) => ({ ...line, disks: [...line.disks!, ...full[i]!.disks!] }))
  assert.equal(diskGrowth(both)!.mount, '/small')
  // 지금은 없는 마운트
  const gone = [...lines(100, (h) => 10 + h, 1000, '/usb'), { at: NOW + HOUR, intervalMin: 1, values: {}, disks: [['/', GB, 2 * GB] as [string, number, number]] }]
  assert.equal(diskGrowth(gone), undefined)
})

test('첫 기록 앞은 "앱 꺼짐"이 아니다', async () => {
  const at = (minutes: number): Line => ({ at: NOW - minutes * 60_000, intervalMin: 1, values: { cpu: 1 } })
  const recent = [at(3), at(2), at(1)]
  assert.deepEqual(summarize(recent, '1h', NOW, recent[0]!.at).buckets.map((b) => b.gap), [undefined, undefined, undefined])
  assert.deepEqual(summarize([], '1h', NOW, Infinity).buckets, [])
  const day = summarize(recent, '24h', NOW, recent[0]!.at)
  assert.deepEqual([day.buckets[0]!.gap, day.buckets.filter((b) => b.gap).length], [undefined, 0])
  // 첫 기록 뒤의 빈 곳은 꺼져 있던 것
  assert.equal(summarize(recent, '24h', NOW, NOW - DAY).buckets[0]!.gap, 'off')

  const history = createHistory({ dir: tempDir(), keepDays: () => 7, report: () => assert.fail('못 적음'), now: () => NOW })
  const id = '00000000-0000-4000-8000-000000000001'
  assert.deepEqual(await historyView(history, id, '24h', NOW), { from: NOW - DAY, to: NOW, stepMs: 300_000, buckets: summarize([], '24h', NOW, Infinity).buckets })
  await history.append(id, { at: NOW - 3 * DAY, intervalMin: 1, values: { cpu: 5 } })
  for (const line of recent) await history.append(id, line)
  assert.equal(await history.first(id), NOW - 3 * DAY)
  const hour = await historyView(history, id, '1h', NOW)
  // 앞의 기록이 있으니 그 사이는 꺼져 있던 것
  assert.deepEqual([hour.first, hour.buckets[0]!.gap, hour.growth], [NOW - 3 * DAY, 'off', undefined])
  assert.equal((await historyView(history, id, '7d', NOW)).first, NOW - 3 * DAY)
})

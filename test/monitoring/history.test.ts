// 기록 파일: 망가진 줄, 보관 기간, 지우기, 바꿔치기한 링크
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { historyDayMaxBytes } from '../../src/main/config/monitoring'
import { decode, encode, sinceMoved, type Line } from '../../src/main/monitoring/history/format'
import { createHistory, dayOf } from '../../src/main/monitoring/history/store'
import { historyView } from '../../src/main/monitoring/history/view'
import { usualOf } from '../../src/main/monitoring/checks/usual'
import type { Problem } from '../../src/shared/models/app'
import { tempDir, unixModes } from '../helpers/temp'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const DAY = 86_400_000
const NOW = new Date(2026, 5, 15, 12).getTime()
const line = (at: number, cpu = 1): Line => ({ at, intervalMin: 1, values: { cpu } })

function make(keepDays = 7) {
  const dir = join(tempDir(), 'monitoring')
  const problems: Problem[] = []
  const clock = { now: NOW }
  const history = createHistory({ dir, keepDays: () => keepDays, report: (p) => void problems.push(p), now: () => clock.now })
  const file = (id: string, at = NOW): string => join(dir, id, `${dayOf(at)}.jsonl`)
  return { dir, history, problems, clock, file }
}

test('적고 읽는다. 폴더 700, 파일 600, id가 우리 모양이 아니면 아무것도 하지 않는다', async () => {
  const { dir, history, file } = make()
  await history.append(A, line(NOW - 1000, 5))
  await history.append('../../x', line(NOW))
  await history.append('a', line(NOW))
  assert.deepEqual(await history.read(A, NOW - 10_000), [line(NOW - 1000, 5)])
  assert.deepEqual(readdirSync(dir), [A])
  assert.deepEqual(await history.read('../x', 0), [])
  if (unixModes) assert.deepEqual([statSync(dir).mode & 0o777, statSync(join(dir, A)).mode & 0o777, statSync(file(A)).mode & 0o777], [0o700, 0o700, 0o600])
  assert.equal(await history.usage(), statSync(file(A)).size)
})

test('줄은 짧다: 값을 모두 담아도 200byte 안', () => {
  const full = encode({
    at: NOW,
    intervalMin: 1,
    values: { cpu: 23.456, cpuIowait: 1.23, cpuSteal: 0.55, memory: 61.234, swap: 3.21, disk: 71.9, rx: 1234567.8, tx: 234567.1, diskRead: 345678.9, diskWrite: 456789.1, diskIo: 802468, responseMs: 34.56, retransPercent: 0.123 },
    cpuMax: 99.1
  })
  assert.ok(Buffer.byteLength(full) < 200, `${Buffer.byteLength(full)} ${full}`)
  assert.equal(decode(full.trim())!.values.cpu, 23.5)
})

test('망가진 줄, 반쯤 쓰인 마지막 줄, 뒤섞인 시각, 미래 시각', async () => {
  const { history, file } = make()
  await history.append(A, line(NOW - 3000, 1))
  appendFileSync(
    file(A),
    [
      'garbage',
      '{"v":2,"t":1}',
      JSON.stringify({ v: 1, t: NOW - 5000, i: 1, c: 2 }),
      JSON.stringify({ v: 1, t: NOW + DAY, i: 1, c: 3 }),
      JSON.stringify({ v: 1, t: NOW - 1000, i: 1, c: -4, m: 'x', rx: 5, d: 1e9 }),
      JSON.stringify({ v: 1, t: NOW - 900, i: 0, c: 1 }),
      `{"v":1,"t":${NOW - 500},"i":1,"c"`
    ].join('\n')
  )
  // 쓰다 만 줄에 이어 붙이지 않는다
  await history.append(A, line(NOW - 100, 6))
  const read = await history.read(A, NOW - 10_000)
  assert.deepEqual(read.map((l) => [l.at - NOW, l.values]), [[-5000, { cpu: 2 }], [-3000, { cpu: 1 }], [-1000, { rx: 5, disk: 100 }], [-100, { cpu: 6 }]])
})

test('큰 파일은 상한까지만 적고 읽는다', async () => {
  const { dir, history, file } = make()
  mkdirSync(join(dir, A), { recursive: true })
  const one = encode(line(NOW - 1000, 1))
  writeFileSync(file(A), one.repeat(Math.ceil(historyDayMaxBytes / one.length) + 1000))
  const size = statSync(file(A)).size
  await history.append(A, line(NOW))
  assert.equal(statSync(file(A)).size, size)
  assert.ok((await history.read(A, 0)).length <= Math.ceil(historyDayMaxBytes / one.length) + 700)
})

test('keepDays가 지난 날만, 이름이 맞는 보통 파일만 지운다. 날짜가 바뀌면 다시', async () => {
  const { dir, history, clock } = make(2)
  mkdirSync(join(dir, A), { recursive: true })
  const old = [3, 2, 0].map((days) => `${dayOf(NOW - days * DAY)}.jsonl`)
  for (const name of [...old, 'note.txt', '2000-01-01.jsonl.bak']) writeFileSync(join(dir, A, name), '')
  mkdirSync(join(dir, A, '2000-01-02.jsonl'))
  history.start()
  await history.idle()
  history.stop()
  const left = () => readdirSync(join(dir, A)).sort()
  assert.deepEqual(left(), ['2000-01-01.jsonl.bak', '2000-01-02.jsonl', old[1], old[2], 'note.txt'])
  clock.now += DAY
  await history.append(A, line(clock.now))
  await history.idle()
  assert.ok(!left().includes(old[1]!))
})

test('보관 기간을 줄이면 같은 날에도 바로 지운다', async () => {
  const dir = join(tempDir(), 'monitoring')
  let keep = 7
  const history = createHistory({ dir, keepDays: () => keep, report: () => {}, now: () => NOW })
  mkdirSync(join(dir, A), { recursive: true })
  const names = [3, 0].map((days) => `${dayOf(NOW - days * DAY)}.jsonl`)
  for (const name of names) writeFileSync(join(dir, A, name), '')
  await history.cleanup()
  assert.equal(readdirSync(join(dir, A)).length, 2)
  keep = 1
  await history.cleanup()
  assert.deepEqual(readdirSync(join(dir, A)), [names[1]])
})

test('서버를 지우면 그 서버의 것만. 줄 서 있던 것과 뒤에 온 것이 되살리지 않는다', async () => {
  const { dir, history } = make()
  await history.append(B, line(NOW))
  const pending = [history.append(A, line(NOW - 2)), history.removeServer(A), history.append(A, line(NOW - 1))]
  await Promise.all(pending)
  assert.deepEqual(readdirSync(dir), [B])
  // [기록 지우기] 앞의 것은 지워지고, 뒤의 것은 새 기록이다
  const clearing = [history.append(B, line(NOW - 2, 2)), history.clear(), history.append(B, line(NOW - 1, 3))]
  await Promise.all(clearing)
  assert.deepEqual((await history.read(B, 0)).map((l) => l.values.cpu), [3])
})

test('링크로 바꿔치기한 폴더와 파일, 하드 링크는 따라가지 않는다', { skip: process.platform === 'win32' }, async () => {
  const outside = tempDir()
  const victim = join(outside, `${dayOf(NOW - 30 * DAY)}.jsonl`)
  writeFileSync(victim, 'keep\n')

  const linked = make()
  mkdirSync(linked.dir)
  symlinkSync(outside, join(linked.dir, A))
  await linked.history.append(A, line(NOW))
  await linked.history.append(A, line(NOW))
  linked.history.start()
  await linked.history.clear()
  await linked.history.removeServer(A)
  linked.history.stop()
  assert.deepEqual([readFileSync(victim, 'utf8'), readdirSync(outside).length, linked.problems.length], ['keep\n', 1, 1])

  const root = make()
  symlinkSync(outside, root.dir)
  await root.history.append(A, line(NOW))
  await root.history.clear()
  assert.deepEqual([readdirSync(outside).length, await root.history.usage()], [1, 0])

  for (const link of [symlinkSync, linkSync]) {
    const inside = make()
    mkdirSync(join(inside.dir, A), { recursive: true })
    link(victim, inside.file(A))
    await inside.history.append(A, line(NOW))
    assert.deepEqual(await inside.history.read(A, 0), [])
    assert.equal(readFileSync(victim, 'utf8'), 'keep\n')
    await inside.history.clear()
    assert.ok(existsSync(victim))
  }
})

test('못 적으면 한 번만 알리고 이어 간다', async () => {
  const { dir, history, problems } = make()
  writeFileSync(dir, '폴더 자리에 파일')
  await history.append(A, line(NOW))
  await history.append(A, line(NOW))
  assert.equal(problems.length, 1)
})

test('접속하는 곳이 바뀐 표시: 껐다 켜도 남고, 평소의 값과 늘어나는 빠르기는 그 뒤의 줄만. 그래프의 앞 기록은 그대로', async () => {
  const { dir, history } = make(30)
  const GB = 1024 ** 3
  const change = NOW - 2 * DAY
  const full = (at: number, ms: number, used: number): Line => ({ at, intervalMin: 1, values: { responseMs: ms, disk: used }, disks: [['/', used * GB, 100 * GB]] })
  for (let at = change - 5 * DAY; at < change; at += DAY / 6) await history.append(A, full(at, 5, 20 + (20 * (at - change + 5 * DAY)) / DAY / 2))
  await history.append(A, { at: change, intervalMin: 1, values: {}, moved: true })
  for (let at = change + 60_000; at < NOW; at += DAY / 6) await history.append(A, full(at, 120, 3))
  const again = createHistory({ dir, keepDays: () => 30, report: () => {}, now: () => NOW })
  const lines = await again.read(A, 0)
  assert.equal(lines.filter((l) => l.moved).length, 1)
  assert.equal(sinceMoved(lines).moved, change)
  assert.ok(sinceMoved(lines).lines.every((l) => l.at > change))
  assert.equal(usualOf(lines).responseMs, 120)
  assert.ok(!usualOf(lines).growth?.fullInDays)
  const view = await historyView(again, A, '7d', NOW)
  assert.equal(view.moved, change)
  assert.equal(view.first, change - 5 * DAY)
  assert.ok(view.buckets.some((b) => b.at < change - DAY && b.values?.disk), '앞의 기록도 보인다')
  assert.ok(!view.growth?.fullInDays, JSON.stringify(view.growth))
  assert.equal((await historyView(again, A, '1h', NOW)).moved, undefined)
})

test('표시만 있는 파일은 첫 기록으로 세지 않는다', async () => {
  const { history } = make(30)
  await history.append(A, { at: NOW - 2 * DAY, intervalMin: 1, values: {}, moved: true })
  assert.equal(await history.first(A), undefined)
  await history.append(A, line(NOW))
  assert.equal(await history.first(A), NOW)
})

test('늘어나는 빠르기: "확인할 것"이 낸 것이 있으면 1시간에도 같은 것을 준다', async () => {
  const { history } = make(30)
  const growth = { mount: '/', bytesPerDay: 1024 ** 3 }
  for (const range of ['1h', '24h', '7d'] as const) assert.deepEqual((await historyView(history, A, range, NOW, { growth })).growth, growth)
  assert.equal((await historyView(history, A, '7d', NOW, {})).growth, undefined)
})

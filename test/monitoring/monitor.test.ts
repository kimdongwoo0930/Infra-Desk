// 언제 읽나: 원하는 간격 가운데 짧은 것, 겹치지 않기, 끊김과 다시 연결, 잠자기
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { harness } from './fakes'

const gaps = (reads: number[]): number[] => reads.slice(1).map((at, i) => Math.round((at - reads[i]!) * 10) / 10)

test('붙으면 바로, 1초 뒤 한 번 더, 느린 읽기. 그 뒤는 일반 간격', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(1000)
  assert.deepEqual([h.reads, h.slows], [[0, 1], [0]])
  await h.run(180_000)
  assert.deepEqual(h.reads, [0, 1, 61, 121, 181])
  // 보고 있지 않으면 디스크도 일반 간격
  assert.deepEqual(h.slows, [0, 61, 121, 181])
})

test('둘이 원하면 짧은 것, 하나가 그만두면 남은 것, 모두 그만두면 원래로', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(10_000)
  const slow = h.monitor.want('a', 5000)
  const fast = h.monitor.want('a', 2000)
  h.reads.length = 0
  await h.run(6000)
  assert.ok(gaps(h.reads).length >= 2 && gaps(h.reads).every((gap) => gap === 2), String(gaps(h.reads)))
  fast()
  h.reads.length = 0
  await h.run(15_000)
  assert.deepEqual(gaps(h.reads), [5, 5])
  slow()
  h.reads.length = 0
  await h.run(130_000)
  assert.deepEqual(gaps(h.reads), [60])
})

test('보기 시작하면 바로 읽는다. 방금 읽었으면 1초 뒤에', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(20_000)
  h.reads.length = 0
  const release = h.monitor.want('a', 5000)
  await h.run(0)
  assert.deepEqual(h.reads, [20])
  release()
  h.monitor.want('a', 5000)
  await h.run(1000)
  assert.deepEqual(h.reads, [20, 21])
})

test('원하는 것이 지금 없다고 하면(가려진 창) 일반 간격', async () => {
  const h = harness()
  let visible = true
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', () => (visible ? 5000 : undefined))
  await h.run(20_000)
  visible = false
  h.monitor.replan('a')
  h.reads.length = 0
  await h.run(120_000)
  assert.deepEqual(gaps(h.reads), [60])
})

test('보고 있는 서버의 디스크는 1분마다. 실패하면 앞의 값을 두고 빠른 읽기는 그대로', async () => {
  const h = harness({ normalMin: 10 })
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', 5000)
  await h.run(10_000)
  h.state.disks = undefined
  h.slows.length = 0
  const before = h.reads.length
  await h.run(120_000)
  assert.deepEqual(h.slows.map((s) => Math.round(s)), [61, 121])
  assert.ok(h.reads.length - before >= 23)
  assert.equal(h.monitor.overview('a').snapshot!.disks![0]!.used, 50)
})

test('설정을 바꾸면 바로 따른다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  h.settings.normalMin = 2
  h.monitor.sync()
  h.reads.length = 0
  await h.run(300_000)
  assert.deepEqual(gaps(h.reads), [120])
})

test('간격이 150초보다 길면 때마다 1초 사이로 두 번 읽어 지금 값을 낸다', async () => {
  const h = harness({ normalMin: 60 })
  h.connect('a')
  h.monitor.sync()
  await h.run(3_600_000 * 2 + 5000)
  assert.deepEqual(h.reads.map(Math.round), [0, 1, 3601, 3602, 7202, 7203])
  assert.equal(h.monitor.overview('a').snapshot!.cpuPercent, 10)
})

test('간격보다 오래 걸리는 서버: 겹치지 않고, 끝난 뒤 걸린 만큼 쉬고 한 번', async () => {
  const h = harness()
  h.state.takes = 3000
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', 1000)
  await h.run(30_000)
  assert.ok(gaps(h.reads).every((gap) => gap === 6), String(gaps(h.reads)))
  assert.ok(h.reads.length <= 6)
})

test('끊기면 옛 읽기를 그만두고, 다시 붙으면 새로. 지운 서버는 떨어진다', async () => {
  const h = harness()
  h.state.takes = 500
  h.connect('a')
  h.monitor.sync()
  await h.run(100)
  h.down('a', { kind: 'unreachable', since: 0, reason: 'timeout', detail: '', hints: [] })
  h.monitor.sync()
  await h.run(1000)
  assert.equal(h.state.aborted, 1)
  assert.equal(h.monitor.summary('a'), null)
  h.connect('a')
  h.monitor.sync()
  h.reads.length = 0
  await h.run(2000)
  assert.equal(h.reads.length, 2)
  h.ids.length = 0
  h.monitor.sync()
  await h.run(600_000)
  assert.equal(h.reads.length, 2)
  assert.equal(h.pending(), 0)
})

test('잠들면 멈추고, 깨면 연결을 살필 시간을 두고 잇는다. 끄면 타이머가 남지 않는다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  h.monitor.sleep()
  h.reads.length = 0
  await h.run(600_000)
  assert.equal(h.reads.length, 0)
  h.monitor.wake()
  await h.run(4900)
  assert.equal(h.reads.length, 0)
  await h.run(1200)
  assert.equal(h.reads.length, 2)
  h.monitor.stop()
  await h.run(600_000)
  assert.deepEqual([h.reads.length, h.pending()], [2, 0])
})

test('읽는 중에 잠들고 깨 보니 연결이 없으면, 곧바로 까닭 줄을 적기 시작한다', async () => {
  const h = harness()
  h.state.takes = 500
  h.connect('a')
  h.monitor.sync()
  await h.run(100)
  h.monitor.sleep()
  await h.run(600_000)
  h.down('a', { kind: 'unreachable', since: 0, reason: 'timeout', detail: '', hints: [] })
  h.lines.length = 0
  h.monitor.wake()
  await h.run(180_000)
  assert.deepEqual(h.lines.map((l) => l.line.gap), ['down', 'down', 'down', 'down'])
})

test('한 번 못 읽으면 앞의 값을 두고, 이어서 두 번이면 비운다. 응답 시간만 못 쟀으면 다른 값은 그대로', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', 5000)
  await h.run(10_000)
  const now = () => h.monitor.overview('a').snapshot!
  h.state.fail = true
  await h.run(5000)
  assert.deepEqual([now().cpuPercent, now().memory?.used, now().responseMs, h.monitor.summary('a')?.cpuPercent], [10, 1, 20, 10])
  await h.run(5000)
  assert.deepEqual([now().cpuPercent, now().memory, now().disks?.length], [undefined, undefined, 1])
  h.state.fail = false
  await h.run(5000)
  assert.equal(now().cpuPercent, 10)
  h.state.rtt = undefined
  h.state.cpu = 30
  await h.run(5000)
  assert.deepEqual([now().cpuPercent, now().responseMs], [30, 20])
  await h.run(5000)
  assert.deepEqual([now().cpuPercent, now().responseMs], [30, undefined])
})

test('홈에 보낼 %: CPU, 메모리, "/"의 디스크', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  assert.deepEqual(h.monitor.summary('a'), { readAt: h.monitor.summary('a')!.readAt, cpuPercent: 10, memoryPercent: 25, diskPercent: 50 })
})

test('느린 읽기가 시간을 넘긴 서버: 10분 쉬고, 또 넘기면 다시 연결해도 읽지 않는다. 앞의 디스크 값은 둔다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', 5000)
  await h.run(10_000)
  const now = () => h.monitor.overview('a').snapshot!
  const readAt = now().disksAt
  assert.equal(now().disksFailed, undefined)
  h.state.disks = 'timeout'
  h.slows.length = 0
  await h.run(60_000)
  assert.equal(h.slows.length, 1)
  assert.deepEqual([now().disksFailed, now().disksAt, now().disks?.length, h.monitor.summary('a')!.diskPercent], [true, readAt, 1, undefined])
  await h.run(9 * 60_000)
  assert.equal(h.slows.length, 1)
  await h.run(2 * 60_000)
  assert.equal(h.slows.length, 2)
  // 다시 연결해도 서버의 것은 기억한다
  h.down('a', { kind: 'unreachable', since: 0, reason: 'timeout', detail: '', hints: [] })
  h.monitor.sync()
  h.connect('a')
  h.monitor.sync()
  await h.run(3 * 3_600_000)
  assert.equal(h.slows.length, 2)
})

test('빠른 읽기가 이어서 시간을 넘기면 간격을 두 배씩 5분까지. 한 번 되면 원래대로', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', 5000)
  await h.run(11_000)
  h.state.hang = true
  h.reads.length = 0
  await h.run(1_300_000)
  assert.deepEqual(gaps(h.reads).slice(0, 8), [5, 10, 20, 40, 80, 160, 300, 300])
  // 다시 보기 시작해도 당기지 않는다
  const count = h.reads.length
  h.monitor.poke('a')
  await h.run(2000)
  assert.equal(h.reads.length, count)
  // 간격을 늘린 동안의 줄은 그만큼을 덮는다
  assert.equal(h.lines.at(-1)!.line.intervalMin, 5)
  h.state.hang = false
  await h.run(300_000)
  h.reads.length = 0
  await h.run(20_000)
  assert.deepEqual(gaps(h.reads), [5, 5, 5])
})

test('디스크 읽기의 시간 넘김: 한 번 되면 다시 세고, 빠른 읽기도 안 되면 네트워크 탓이라 세지 않는다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  const blackout = async (): Promise<void> => {
    h.state.fail = true
    h.state.disks = 'timeout'
    await h.run(61_000)
    h.state.fail = false
    h.state.disks = [{ mount: '/', used: 50, total: 100 }]
  }
  await h.run(1000)
  for (let i = 0; i < 4; i++) {
    await blackout()
    await h.run(20 * 60_000)
  }
  const before = h.slows.length
  await h.run(5 * 60_000)
  assert.ok(h.slows.length >= before + 4, `${before} ${h.slows.length}`)
  // 빠른 읽기는 되는데 디스크만 매달리면 두 번에서 멈춘다
  h.state.disks = 'timeout'
  await h.run(30 * 60_000)
  const stopped = h.slows.length
  await h.run(60 * 60_000)
  assert.equal(h.slows.length, stopped)
})

test('디스크를 읽던 중에 끊기면 다음 연결에서 3분 쉬고 읽는다. 앞의 값은 낡은 것으로', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(1000)
  h.state.disks = 'lost'
  await h.run(61_000)
  const cut = h.slows.at(-1)!
  h.state.disks = [{ mount: '/', used: 50, total: 100 }]
  h.connect('a')
  h.monitor.sync()
  await h.run(1000)
  assert.equal(h.monitor.overview('a').snapshot?.disksFailed, true)
  assert.ok(h.monitor.overview('a').snapshot?.disks)
  await h.run(5 * 60_000)
  assert.ok(h.slows.find((at) => at > cut)! - cut >= 180)
  assert.equal(h.monitor.overview('a').snapshot?.disksFailed, undefined)
})

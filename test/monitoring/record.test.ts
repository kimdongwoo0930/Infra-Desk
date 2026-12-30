// 무엇을 적나: 일반 간격 동안의 평균, 연결이 안 된 동안의 까닭
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ServerStatus } from '../../src/shared/models/status'
import type { Sample } from '../../src/main/monitoring/sample'
import { harness } from './fakes'

/** 서버의 시계와 쌓인 값. busy(초)만큼 CPU를 썼다 */
function server(h: ReturnType<typeof harness>) {
  const made = { bootId: 'a', busy: 0, rx: 0, started: 0 }
  h.state.sample = (): Sample => {
    const time = h.clock.mono() / 1000 - made.started
    return {
      time,
      bootId: made.bootId,
      cpuTicks: { total: time * 100, idle: (time - made.busy) * 100, iowait: 0, steal: 0 },
      net: new Map([['eth0', [made.rx, 0]]])
    }
  }
  return made
}
const values = (h: ReturnType<typeof harness>) => h.lines.filter(({ line }) => !line.gap).map(({ line }) => line)

test('5초로 보는 동안 치솟은 CPU가 1분 줄의 평균에 맞게 들어간다', async () => {
  const h = harness()
  const made = server(h)
  h.connect('a')
  h.monitor.sync()
  h.monitor.want('a', 5000)
  await h.run(3000)
  assert.equal(values(h).length, 1)
  h.state.cpu = 10
  await h.run(30_000)
  // 그 1분 가운데 6초를 꽉 썼다. 5초 값 하나는 100%, 나머지는 0
  made.busy += 6
  made.rx += 6_000_000
  h.state.cpu = 100
  await h.run(5000)
  h.state.cpu = 10
  await h.run(30_000)
  const line = values(h)[1]!
  const span = (line.at - values(h)[0]!.at) / 1000
  assert.ok(Math.abs(line.values.cpu! - (6 / span) * 100) < 0.2, `${line.values.cpu} ${span}`)
  assert.ok(Math.abs(line.values.rx! - 6_000_000 / span) < 2000, `${line.values.rx}`)
  assert.equal(line.cpuMax, 100)
  // 잰 값은 평균
  assert.deepEqual([line.values.responseMs, line.values.memory, line.values.disk], [20, 25, 50])
})

test('막 붙었으면 1초 사이의 값으로 첫 줄. normalMin 60에서도 평균이 나온다', async () => {
  const h = harness({ normalMin: 60 })
  const made = server(h)
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  assert.equal(h.lines.length, 1)
  assert.equal(values(h)[0]!.values.cpu, 10)
  made.busy = 360
  await h.run(3_700_000)
  const line = values(h)[1]!
  assert.ok(Math.abs(line.values.cpu! - 10) < 0.1, String(line.values.cpu))
  assert.equal(line.intervalMin, 60)
})

test('재부팅을 사이에 두면 쌓인 값의 차이를 버리고 읽은 값의 평균', async () => {
  const h = harness()
  const made = server(h)
  h.connect('a')
  h.monitor.sync()
  await h.run(30_000)
  made.bootId = 'b'
  made.started = h.clock.mono() / 1000
  await h.run(40_000)
  const line = values(h).at(-1)!
  assert.equal(line.values.cpu, 10)
  assert.ok(line.values.rx === 100)
})

test('연결이 안 된 동안에는 간격마다 까닭. "확인 중"은 적지 않고, 다시 붙으면 앞과 잇지 않는다', async () => {
  const h = harness()
  const made = server(h)
  h.down('a', { kind: 'checking' })
  h.monitor.sync()
  await h.run(120_000)
  assert.equal(h.lines.length, 0)
  h.down('a', { kind: 'unreachable', since: 0, reason: 'timeout', detail: '', hints: [] })
  h.monitor.sync()
  await h.run(125_000)
  assert.deepEqual(h.lines.map(({ line }) => line.gap), ['down', 'down', 'down'])
  const cases: [ServerStatus, string][] = [
    [{ kind: 'auth-failed', since: 0, reason: 'auth', detail: '', hints: [] }, 'auth'],
    [{ kind: 'input-needed', need: 'password' }, 'auth'],
    [{ kind: 'tailscale-off', since: 0 }, 'tailscale'],
    [{ kind: 'unreachable', since: 0, reason: 'offline', detail: '', hints: [] }, 'offline']
  ]
  for (const [status, gap] of cases) {
    h.lines.length = 0
    h.down('a', status)
    h.monitor.sync()
    await h.run(65_000)
    assert.equal(h.lines.at(-1)?.line.gap, gap)
  }
  h.lines.length = 0
  made.rx = 9_000_000_000
  h.connect('a')
  h.monitor.sync()
  await h.run(70_000)
  // 끊긴 동안 쌓인 값이 평균에 섞이지 않는다
  assert.equal(values(h)[0]!.values.rx, 100)
})

test('연결돼 있는데 읽지 못하면 "읽기 실패". 지금 값은 비고 디스크는 남는다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  h.state.fail = true
  await h.run(125_000)
  assert.equal(h.lines.at(-1)!.line.gap, 'read')
  const snapshot = h.monitor.overview('a').snapshot!
  assert.deepEqual([snapshot.cpuPercent, snapshot.network, snapshot.memory, snapshot.disks?.length, snapshot.ports], [undefined, undefined, undefined, 1, undefined])
})

test('마운트별 쓴 양은 한 시간에 한 번', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(2 * 3_600_000 + 120_000)
  const kept = h.lines.filter(({ line }) => line.disks)
  assert.equal(kept.length, 3)
  assert.deepEqual(kept[0]!.line.disks, [['/', 50, 100]])
})

test('시계가 되돌아가면 바로 적는다. 최근 1시간에는 앞선 점이 남지 않는다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(200_000)
  const before = h.lines.length
  h.turn(-3_600_000)
  await h.run(62_000)
  assert.equal(h.lines.length, before + 1)
  const recent = h.monitor.overview('a').lastHour
  assert.ok(recent.every((p) => p.at <= h.clock.now()), String(recent.map((p) => p.at - h.clock.now())))
})

test('앱을 켜면 파일의 최근 1시간으로 그래프가 이어진다', async () => {
  const at = Date.UTC(2026, 5, 1) - 120_000
  const h = harness({ old: [{ at, intervalMin: 1, values: { cpu: 5 } }, { at: at + 60_000, intervalMin: 1, values: {}, gap: 'down' }] })
  h.connect('a')
  h.monitor.sync()
  await h.run(70_000)
  const recent = h.monitor.overview('a').lastHour
  // 파일의 것 하나(까닭 줄은 점이 아니다) + 새로 적은 둘
  assert.deepEqual([recent[0]!.cpu, recent.length], [5, 3])
  // [기록 지우기]
  h.monitor.cleared()
  assert.deepEqual(h.monitor.overview('a').lastHour, [])
})

test('접속하는 곳을 바꾸면 작은 그래프를 비우고, 다시 켜도 표시 뒤의 것만 잇는다', async () => {
  const at = Date.UTC(2026, 5, 1) - 180_000
  const h = harness({ old: [{ at, intervalMin: 1, values: { cpu: 5 } }, { at: at + 60_000, intervalMin: 1, values: {}, moved: true }, { at: at + 120_000, intervalMin: 1, values: { cpu: 7 } }] })
  h.connect('a')
  h.monitor.sync()
  await h.run(70_000)
  assert.equal(h.monitor.overview('a').lastHour[0]!.cpu, 7)
  h.monitor.moved('a')
  assert.deepEqual([h.monitor.overview('a').lastHour, h.monitor.overview('a').snapshot], [[], null])
})

test('두 번 이어서 못 읽으면 까닭을 주고, 한 번 읽으면 없앤다', async () => {
  const h = harness()
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  h.state.fail = true
  await h.run(60_000)
  assert.equal(h.monitor.overview('a').unread, undefined)
  await h.run(60_000)
  assert.equal(h.monitor.overview('a').unread, 'failed')
  h.state.hang = true
  await h.run(60_000)
  assert.equal(h.monitor.overview('a').unread, 'timeout')
  h.state.hang = h.state.fail = false
  await h.run(600_000)
  assert.equal(h.monitor.overview('a').unread, undefined)
})

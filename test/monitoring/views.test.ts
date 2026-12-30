// 화면으로: 보고 있는 창에만, 바뀐 서버의 것만. 가려진 창은 원하지 않는 것으로
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHandlers } from '../../src/main/ipc/handlers'
import { createMonitorViews } from '../../src/main/ipc/monitorHandlers'
import { EVENTS, INVOKE } from '../../src/shared/bridge/bridge'
import type { HomeCard } from '../../src/shared/models/overview'
import { harness } from './fakes'

function make(withMonitor = true) {
  const h = harness({ ids: ['a', 'b'] })
  const visible = new Set([1, 2])
  const sent: [number, string, string][] = []
  const views = createMonitorViews({
    monitor: () => (withMonitor ? h.monitor : undefined),
    servers: () => h.ids,
    watchingSec: () => 5,
    windows: () => [1, 2],
    visible: (owner) => visible.has(owner),
    send: (owner, channel, payload) => void sent.push([owner, channel, (payload as { id: string }).id])
  })
  return { h, views, visible, sent }
}
const gaps = (reads: number[]): number[] => reads.slice(1).map((at, i) => Math.round((at - reads[i]!) * 10) / 10)

test('보는 창이 있으면 5초, 가리면 일반 간격, 다시 보이면 바로. 새로 고치면 없어진다', async () => {
  const { h, views, visible } = make()
  h.ids.length = 1
  h.connect('a')
  h.monitor.sync()
  await h.run(2000)
  views.watch(1, 'a')
  views.watch(1, 'a')
  await h.run(20_000)
  h.reads.length = 0
  await h.run(10_000)
  assert.deepEqual(gaps(h.reads), [5])
  visible.delete(1)
  views.visibility(1)
  h.reads.length = 0
  await h.run(130_000)
  assert.deepEqual(gaps(h.reads), [60])
  visible.add(1)
  const asleepFor = h.clock.mono() / 1000
  h.reads.length = 0
  views.visibility(1)
  await h.run(1000)
  assert.ok(h.reads[0]! - asleepFor <= 1, String(h.reads))
  // 구독 둘 가운데 하나만 그만두면 그대로
  views.unwatch(1, 'a')
  h.reads.length = 0
  await h.run(15_000)
  assert.ok(h.reads.length >= 2)
  views.closeOwner(1)
  h.reads.length = 0
  await h.run(130_000)
  assert.deepEqual(gaps(h.reads), [60])
})

test('바뀐 서버의 것만, 보이는 창에만. 지표는 보는 창에만', async () => {
  const { h, views, visible, sent } = make()
  h.connect('a')
  views.watch(2, 'b')
  views.watch(2, 'no-such')
  views.watch(2, 5)
  visible.delete(1)
  sent.length = 0
  views.changed('a')
  views.changed('b')
  assert.deepEqual(sent, [
    [2, EVENTS.summaryChanged, 'a'],
    [2, EVENTS.summaryChanged, 'b'],
    [2, EVENTS.overviewChanged, 'b']
  ])
  assert.deepEqual(views.now('no-such'), { snapshot: null, lastHour: [], attempts: [] })
  for (const range of ['1y', 'toString', 3, undefined]) assert.deepEqual((await views.history('a', range)).buckets, [])
  assert.ok((await views.history('a', '1h')).to > 0)
})

test('모니터링 탭은 같은 간격으로 읽고 열린 포트는 읽지 않는다. 개요와 함께 열면 따로 센다', async () => {
  const h = harness({ ids: ['a'] })
  let ports = 0
  const views = createMonitorViews({
    monitor: () => h.monitor,
    ports: () => ({ want: () => (ports++, () => void ports--), view: () => undefined, poke: () => {} }) as never,
    servers: () => h.ids,
    watchingSec: () => 5,
    windows: () => [1],
    visible: () => true,
    send: () => {}
  })
  h.connect('a')
  h.monitor.sync()
  views.watch(1, 'a', true)
  await h.run(20_000)
  h.reads.length = 0
  await h.run(10_000)
  assert.deepEqual([gaps(h.reads), ports], [[5], 0])
  views.watch(1, 'a')
  views.unwatch(1, 'a', true)
  h.reads.length = 0
  await h.run(10_000)
  assert.deepEqual([gaps(h.reads), ports], [[5], 1])
  views.unwatch(1, 'a')
  h.reads.length = 0
  await h.run(130_000)
  assert.deepEqual([gaps(h.reads), ports], [[60], 0])
})

test('기능이 꺼져 있으면 아무것도 하지 않는다', async () => {
  const { views, sent, h } = make(false)
  h.connect('a')
  views.watch(1, 'a')
  views.changed('a')
  views.visibility(1)
  await h.run(60_000)
  assert.deepEqual([sent, h.reads, views.summaries(), (await views.history('a', '7d')).buckets], [[], [], {}, []])
})

test('설정의 [기록 지우기]와 크기, 지운 서버', async () => {
  const calls: string[] = []
  let broken = false
  const handlers = createHandlers({
    data: { usage: () => ({ monitoringBytes: 0 }), servers: { remove: async () => ({ ok: true, value: undefined }) } },
    log: { count: async () => 3 },
    checks: { serversChanged: () => {} },
    dataChanged: () => {},
    monitoring: {
      usage: async () => 1234,
      clear: async () => {
        if (broken) throw new Error('EACCES')
        calls.push('clear')
      },
      removed: async (id: string) => void calls.push(`removed ${id}`)
    }
  } as never)(1)
  assert.deepEqual(await handlers[INVOKE.dataUsage](), { monitoringBytes: 1234, commandCount: 3 })
  assert.deepEqual(await handlers[INVOKE.dataClearMonitoring](), { ok: true, value: undefined })
  await handlers[INVOKE.serversRemove]('abc')
  broken = true
  assert.equal(((await handlers[INVOKE.dataClearMonitoring]()) as { ok: boolean }).ok, false)
  assert.deepEqual(calls, ['clear', 'removed abc'])
})

test('홈의 카드: 보는 창에만, 그 서버의 것만. 더 자주 읽지 않고, 가리면 안 보내고, 떠나면 그만둔다', async () => {
  const h = harness({ ids: ['a', 'b'] })
  const visible = new Set([1, 2])
  const sent: [number, string, string, HomeCard][] = []
  const views = createMonitorViews({
    monitor: () => h.monitor,
    servers: () => h.ids,
    watchingSec: () => 5,
    windows: () => [1, 2],
    visible: (owner) => visible.has(owner),
    send: (owner, channel, payload) => {
      const { id, card } = payload as { id: string; card: HomeCard }
      if (channel === EVENTS.cardChanged) sent.push([owner, channel, id, card])
    }
  })
  const to = () => sent.map(([owner, , id]) => `${owner}${id}`)
  h.connect('a')
  h.connect('b')
  h.monitor.sync()
  await h.run(5000)
  assert.deepEqual(to(), [])

  const first = views.watchHome(1)
  views.watchHome(1)
  assert.deepEqual(Object.keys(first), ['a', 'b'])
  h.reads.length = 0
  await h.run(130_000)
  // 두 서버를 1분마다. 카드를 본다고 간격이 줄지 않는다
  assert.equal(h.reads.length, 4, String(h.reads))
  h.changed.splice(0).forEach(views.changed)
  assert.deepEqual([...new Set(to())].sort(), ['1a', '1b'])

  visible.delete(1)
  views.visibility(1)
  sent.length = 0
  views.changed('a')
  assert.deepEqual(to(), [])
  visible.add(1)
  views.visibility(1)
  assert.deepEqual(to(), ['1a', '1b'])

  views.unwatchHome(1)
  sent.length = 0
  views.changed('a')
  assert.deepEqual(to(), ['1a'])
  views.unwatchHome(1)
  sent.length = 0
  views.changed('a')
  assert.deepEqual(to(), [])
  views.watchHome(2)
  views.closeOwner(2)
  views.changed('a')
  assert.deepEqual(to(), [])
})

test('홈의 카드의 값은 서버마다 따로이고, 끊겨도 다시 붙어 새로 읽기까지 앞의 것이 남는다', async () => {
  const h = harness({ ids: ['a', 'b'] })
  h.connect('a')
  h.connect('b')
  h.monitor.sync()
  await h.run(200_000)
  const [a, b] = [h.monitor.card('a'), h.monitor.card('b')]
  assert.ok(a.lastHour.length > 1 && b.lastHour.length > 1)
  assert.notEqual(a.lastHour, b.lastHour)
  assert.deepEqual(Object.keys(a.lastHour.at(-1)!).sort(), ['at', 'cpu', 'intervalMin', 'memory'])
  assert.ok(b.cpuPercent !== undefined && b.memoryPercent !== undefined && b.diskPercent !== undefined)
  const shown = ({ cpuPercent, memoryPercent, diskPercent, lastHour }: HomeCard) => [cpuPercent, memoryPercent, diskPercent, lastHour.length]
  // 끊겨서 다시 확인하는 동안. 왼쪽 목록과 표의 값은 비운다
  h.down('b', { kind: 'checking' })
  h.monitor.sync()
  assert.deepEqual(shown(h.monitor.card('b')), shown(b))
  assert.equal(h.monitor.summary('b'), null)
  // 다시 붙은 바로 뒤, 첫 값을 읽기 전
  h.connect('b')
  h.monitor.sync()
  assert.deepEqual(shown(h.monitor.card('b')), shown(b))
  assert.equal(h.monitor.card('a').lastHour.length, a.lastHour.length)
  // 접속하는 곳이 바뀌면 앞 컴퓨터의 값은 없다. 서버를 지워도
  h.monitor.moved('b')
  assert.deepEqual(h.monitor.card('b'), { lastHour: [] })
  h.ids.splice(h.ids.indexOf('a'), 1)
  h.monitor.sync()
  assert.deepEqual(h.monitor.card('a'), { lastHour: [] })
  assert.deepEqual(h.monitor.card('nobody'), { lastHour: [] })
})

// "확인할 것": 언제 켜지고 꺼지는지, 창이 덜 찼을 때, 값이 없을 때(맥), 끊김, 여러 서버가 같이 느림
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createChecks, type CheckLines } from '../../src/main/monitoring/checks/checks'
import { sharedTrouble } from '../../src/main/monitoring/checks/rules'
import type { Line } from '../../src/main/monitoring/history/format'
import type { CheckKind, DiskUsage, ServerCheck } from '../../src/shared/models/overview'
import { fakeClock, tick } from './fakes'

const GB = 1024 ** 3
const HOUR = 3_600_000
const DAY = 24 * HOUR

interface Values {
  cpu?: number
  steal?: number
  iowait?: number
  memory?: number
  swapGb?: number
  loss?: number
  ms?: number
}

function setup(options: { ids?: string[]; history?: Record<string, Line[]> } = {}) {
  const time = fakeClock()
  const ids = options.ids ?? ['a']
  const links = new Map<string, object>(ids.map((id) => [id, {}]))
  const lines: CheckLines = { cpu: 90, memory: 90, disk: 90 }
  const history = options.history ?? {}
  const told: string[] = []
  let reads = 0
  const checks = createChecks({
    servers: () => ids,
    connection: (id) => links.get(id),
    lines: () => lines,
    history: {
      read: async (id) => {
        reads += 1
        return history[id] ?? []
      }
    },
    changed: (id) => told.push(id),
    clock: time.clock
  })
  const give = (id: string, { cpu, steal, iowait, memory, swapGb, loss, ms }: Values): void =>
    checks.reading(id, {
      ...(cpu !== undefined && { cpu: { percent: cpu, ...(steal !== undefined && { steal }), ...(iowait !== undefined && { iowait }) } }),
      ...(memory !== undefined && { memory: { used: memory, total: 100 } }),
      ...(swapGb !== undefined && { swap: { used: swapGb * GB, total: 8 * GB } }),
      ...(loss !== undefined && { retransPercent: loss }),
      ...(ms !== undefined && { responseMs: ms })
    } as Parameters<typeof checks.reading>[1])
  /** every초마다 같은 값을 seconds초 동안 */
  async function feed(values: Values | Record<string, Values>, seconds: number, every = 5): Promise<void> {
    const each = Object.keys(values).some((key) => ids.includes(key)) ? (values as Record<string, Values>) : Object.fromEntries(ids.map((id) => [id, values as Values]))
    for (let at = 0; at < seconds; at += every) {
      await time.run(every * 1000)
      for (const [id, one] of Object.entries(each)) if (links.has(id)) give(id, one)
      await tick()
    }
  }
  const kinds = (id = 'a'): CheckKind[] => checks.view(id).map((c) => c.kind)
  const one = (kind: CheckKind, id = 'a'): ServerCheck | undefined => checks.view(id).find((c) => c.kind === kind)
  return { time, ids, links, lines, checks, told, give, feed, kinds, one, reads: () => reads }
}

const NOW = fakeClock().clock.now()
/** 5분 창이 다 차는 시간(초). 첫 값은 5초에 */
const FULL = 310

for (const [kind, name, line] of [
  ['cpu', 'cpu', 90],
  ['steal', 'steal', 10],
  ['iowait', 'iowait', 30],
  ['memory', 'memory', 90],
  ['loss', 'loss', 5]
] as const) {
  const off = line - Math.min(5, line / 2)
  const values = (v: number): Values => (name === 'steal' || name === 'iowait' ? { cpu: 1, [name]: v } : { [name]: v })

  test(`${kind}: 창이 다 차기 전에는 말하지 않고, 선에서 켜지고, 선보다 낮은 선 아래에서만 꺼진다`, async () => {
    const h = setup()
    await h.feed(values(line), 300)
    assert.deepEqual(h.kinds(), [])
    await h.feed(values(line), 10)
    assert.deepEqual(h.kinds(), [kind])
    // 켜진 뒤에는 선 바로 아래여도 남는다
    await h.feed(values(off), FULL)
    assert.deepEqual(h.kinds(), [kind])
    await h.feed(values(off - 0.2), FULL)
    assert.deepEqual(h.kinds(), [])
    // 꺼진 뒤에는 선 바로 아래로는 다시 켜지지 않는다
    await h.feed(values(line - 0.1), FULL)
    assert.deepEqual(h.kinds(), [])
  })
}

test('값이 없는 것(맥의 steal·iowait·재전송)은 그 줄이 없을 뿐이다', async () => {
  const h = setup()
  await h.feed({ cpu: 99, memory: 50 }, FULL)
  assert.deepEqual(h.kinds(), ['cpu'])
  assert.equal(h.one('cpu')!.percent, 99)
})

test('메모리: 스왑을 쓰면 같이, 90% 이상이면 빨갛게. 심한 차례로 선다', async () => {
  const h = setup()
  await h.feed({ cpu: 99, memory: 96, swapGb: 1.2 }, FULL)
  assert.deepEqual(h.kinds(), ['memory', 'cpu'])
  assert.equal(h.one('memory')!.danger, true)
  assert.equal(h.one('memory')!.swap, 1.2 * GB)
})

test('디스크·메모리의 빨강은 막대와 같은 90%부터. 화면에 적는 정수로 견주고, 선을 낮춰 켜진 것은 빨갛지 않다', async () => {
  const h = setup()
  h.lines.disk = 70
  h.lines.memory = 70
  await h.feed({ cpu: 1, memory: 89 }, FULL)
  h.checks.disks('a', [disk(89.4, {}, '/low'), disk(89.5, {}, '/edge'), disk(70, {}, '/lowered')])
  const red = () => h.checks.view('a').map((c) => [c.mount ?? c.kind, c.danger ?? false])
  assert.deepEqual(red(), [['/edge', true], ['/low', false], ['/lowered', false], ['memory', false]])
  await h.feed({ cpu: 1, memory: 90 }, FULL)
  assert.equal(h.one('memory')!.danger, true)
})

test('"언제부터"는 켜진 때에 머물고, 시계를 되돌리면 앞날이 되지 않는다', async () => {
  const h = setup()
  await h.feed({ cpu: 1 }, FULL)
  await h.feed({ cpu: 99 }, FULL)
  const since = h.one('cpu')!.since!
  assert.ok(since > NOW)
  await h.feed({ cpu: 99 }, 600)
  assert.equal(h.one('cpu')!.since, since)
  h.time.turn(-DAY)
  await h.feed({ cpu: 99 }, 10)
  assert.equal(h.one('cpu')!.since, h.time.clock.now() - 10_000 + 5_000)
})

test('"언제부터": 처음 판단할 때 이미 그랬으면 없고, 꺼진 것을 본 뒤에 켜지면 있다', async () => {
  const h = setup()
  // 창이 덜 찬 동안은 해당하지 않는다고 본 것이 아니다
  await h.feed({ cpu: 99 }, FULL)
  assert.deepEqual([h.kinds(), h.one('cpu')!.since], [['cpu'], undefined])
  await h.feed({ cpu: 99 }, 600)
  assert.equal(h.one('cpu')!.since, undefined)
  await h.feed({ cpu: 1 }, FULL)
  assert.deepEqual(h.kinds(), [])
  await h.feed({ cpu: 99 }, FULL)
  assert.equal(typeof h.one('cpu')!.since, 'number')
})

test('"언제부터": 다시 연결했을 때 이미 그런 것과, 판단할 수 없던 사이에 켜진 것은 없다', async () => {
  const h = setup()
  await h.feed({ cpu: 1 }, FULL)
  h.links.set('a', {})
  await h.feed({ cpu: 99 }, FULL)
  assert.deepEqual([h.kinds(), h.one('cpu')!.since], [['cpu'], undefined])

  const gap = setup()
  await gap.feed({ cpu: 1 }, FULL)
  await gap.time.run(HOUR)
  await gap.feed({ cpu: 99 }, FULL)
  assert.deepEqual([gap.kinds(), gap.one('cpu')!.since], [['cpu'], undefined])
})

test('"언제부터": 선을 바꿔 켜진 것은 없고, 켜져 있던 것은 그대로다. 새 선에서 꺼진 것을 본 뒤에는 있다', async () => {
  const h = setup()
  await h.feed({ cpu: 1, memory: 80 }, FULL)
  await h.feed({ cpu: 95, memory: 80 }, FULL)
  const since = h.one('cpu')!.since
  assert.equal(typeof since, 'number')
  h.lines.memory = 70
  h.checks.settingsChanged()
  assert.deepEqual([h.one('memory')!.since, h.one('cpu')!.since], [undefined, since])
  // 선과 상관없는 설정을 바꿔도 잊지 않는다
  h.checks.settingsChanged()
  assert.equal(h.one('cpu')!.since, since)
  h.lines.memory = 90
  h.checks.settingsChanged()
  assert.equal(h.one('memory'), undefined)
  await h.feed({ cpu: 95, memory: 99 }, FULL)
  assert.equal(typeof h.one('memory')!.since, 'number')

  const disks = setup()
  disks.checks.disks('a', [disk(80)])
  disks.lines.disk = 70
  disks.checks.settingsChanged()
  assert.deepEqual([disks.kinds(), disks.one('disk')!.since], [['disk'], undefined])
})

test('1분 읽기와 5초 읽기가 섞여도 시간으로 센다', async () => {
  const h = setup()
  // 4분은 1분마다 100%, 1분은 5초마다 0%. 개수로 세면 25%, 시간으로 세면 80%
  h.lines.cpu = 70
  await h.feed({ cpu: 100 }, 300, 60)
  await h.feed({ cpu: 0 }, 60)
  assert.equal(h.one('cpu')!.percent, 80)
})

test('값이 2분 30초 넘게 비면 창을 처음부터 채우고, 그동안은 말하지 않는다', async () => {
  const h = setup()
  await h.feed({ cpu: 99 }, FULL)
  await h.time.run(200_000)
  await h.feed({ cpu: 99 }, 5)
  assert.deepEqual(h.kinds(), [])
})

test('끊기면 값으로 말한 것은 없어지고, 다시 붙으면 창을 처음부터 채운다', async () => {
  const h = setup()
  await h.feed({ cpu: 99 }, FULL)
  h.links.delete('a')
  h.checks.sync()
  assert.deepEqual(h.kinds(), [])
  h.links.set('a', {})
  await h.feed({ cpu: 99 }, 290)
  assert.deepEqual(h.kinds(), [])
  await h.feed({ cpu: 99 }, 20)
  assert.deepEqual(h.kinds(), ['cpu'])
})

test('설정의 선을 올리면 켜져 있던 것도 새 선으로 다시 본다', async () => {
  const h = setup()
  await h.feed({ cpu: 92 }, FULL)
  h.lines.cpu = 95
  h.checks.settingsChanged()
  assert.deepEqual(h.kinds(), [])
  h.lines.cpu = 90
  h.checks.settingsChanged()
  assert.deepEqual(h.kinds(), ['cpu'])
})

const disk = (percent: number, extra: Partial<DiskUsage> = {}, mount = '/data'): DiskUsage =>
  ({ mount, total: 100 * GB, used: percent * GB, available: (100 - percent) * GB, ...extra }) as DiskUsage

test('디스크와 inode: 창 없이 바로, 마운트마다, 낮은 선에서 꺼진다', async () => {
  const h = setup()
  h.checks.disks('a', [disk(89.9)])
  assert.deepEqual(h.kinds(), [])
  h.checks.disks('a', [disk(92), disk(96, {}, '/'), disk(10, { inodes: { used: 95, total: 100 } }, '/var')])
  assert.deepEqual(
    h.checks.view('a').map((c) => [c.kind, c.mount, c.percent, c.danger ?? false]),
    [['disk', '/', 96, true], ['disk', '/data', 92, true], ['inode', '/var', 95, false]]
  )
  h.checks.disks('a', [disk(85), disk(84.9, {}, '/'), disk(10, { inodes: { used: 85, total: 100 } }, '/var')])
  assert.deepEqual(h.checks.view('a').map((c) => [c.kind, c.mount]), [['disk', '/data'], ['inode', '/var']])
})

test('"언제부터": 마운트마다 따로다. 새로 붙인 디스크와 inode가 처음부터 차 있으면 없다', () => {
  const h = setup()
  const since = (mount: string, kind = 'disk') => h.checks.view('a').find((c) => c.mount === mount && c.kind === kind)!.since
  const full = { inodes: { used: 95, total: 100 } }
  h.checks.disks('a', [disk(50), disk(95, {}, '/old')])
  assert.equal(since('/old'), undefined)
  h.checks.disks('a', [disk(92), disk(95, {}, '/old'), disk(92, full, '/new')])
  assert.equal(typeof since('/data'), 'number')
  assert.deepEqual([since('/old'), since('/new'), since('/new', 'inode')], [undefined, undefined, undefined])
  // 떼었다가 가득 찬 채로 다시 붙인 것
  h.checks.disks('a', [disk(10), disk(10, {}, '/usb')])
  h.checks.disks('a', [disk(10)])
  h.checks.disks('a', [disk(10), disk(95, {}, '/usb')])
  assert.equal(since('/usb'), undefined)
})

test('끊김은 "언제부터" 없이 끊긴 때를 마지막 다섯 개까지 준다. 시계를 되돌려도 앞날이 아니다', async () => {
  const h = setup()
  const at: number[] = []
  for (let i = 0; i < 7; i++) {
    await h.time.run(60_000)
    h.checks.dropped('a')
    at.push(h.time.clock.now())
  }
  const drops = h.one('drops')!
  assert.deepEqual([drops.since, drops.count, drops.times], [undefined, 7, at.slice(2)])
  const back = at[3]!
  h.time.turn(back - h.time.clock.now())
  h.checks.sync()
  assert.ok(h.one('drops')!.times!.every((time) => time <= back))
})

test('켠 뒤 처음 설정을 바꿔도 "언제부터"는 그대로다', async () => {
  const h = setup()
  await h.feed({ cpu: 1 }, FULL)
  await h.feed({ cpu: 99 }, FULL)
  const since = h.one('cpu')!.since
  assert.equal(typeof since, 'number')
  await h.time.run(60_000)
  h.checks.settingsChanged()
  assert.equal(h.one('cpu')!.since, since)
})

/** days일 동안 하루 gbPerDay씩 느는 기록. 응답 시간은 ms */
function past(now: number, { gbPerDay = 0, usedGb = 80, ms = 30 as number | undefined, spanMs = 3 * DAY }): Line[] {
  const step = spanMs / 200
  return Array.from({ length: 201 }, (_, i) => {
    const at = now - spanMs + i * step
    const used = (usedGb - ((200 - i) * step * gbPerDay) / DAY) * GB
    return { at, intervalMin: 1, values: ms === undefined ? {} : { responseMs: ms }, disks: [['/data', used, 100 * GB]] }
  }) as unknown as Line[]
}

test('곧 가득 참: 디스크 줄이 있으면 거기에 합치고, 없으면 따로', async () => {
  const h = setup({ history: { a: past(NOW, { gbPerDay: 4 }) } })
  h.checks.disks('a', [disk(80)])
  await tick()
  assert.deepEqual(h.kinds(), ['growth'])
  assert.equal(h.one('growth')!.mount, '/data')
  assert.ok(h.one('growth')!.fullInDays! <= 7)
  h.checks.disks('a', [disk(91)])
  assert.deepEqual(h.kinds(), ['disk'])
  assert.ok(h.one('disk')!.fullInDays! <= 7)
  // 떼어 낸 디스크
  h.checks.disks('a', [disk(10, {}, '/')])
  assert.deepEqual(h.kinds(), [])
})

test('느려짐: 평소의 3배이면서 100ms 넘게 클 때. 2배 아래로 내려가야 꺼진다', async () => {
  const h = setup({ history: { a: past(NOW, { ms: 60 }) } })
  await h.feed({ ms: 179 }, FULL)
  assert.deepEqual(h.kinds(), [])
  await h.feed({ ms: 180 }, FULL)
  assert.deepEqual([h.one('slow')!.usualMs, h.one('slow')!.nowMs], [60, 180])
  await h.feed({ ms: 120 }, FULL)
  assert.deepEqual(h.kinds(), ['slow'])
  await h.feed({ ms: 119 }, FULL)
  assert.deepEqual(h.kinds(), [])
})

test('빠른 서버는 3배여도 100ms를 넘게 늘지 않으면 말하지 않는다', async () => {
  const h = setup({ history: { a: past(NOW, { ms: 10 }) } })
  await h.feed({ ms: 109 }, FULL)
  assert.deepEqual(h.kinds(), [])
  await h.feed({ ms: 110 }, FULL)
  assert.deepEqual(h.kinds(), ['slow'])
})

test('기록이 3시간보다 짧으면 느리다고 하지 않는다', async () => {
  const h = setup({ history: { a: past(NOW, { ms: 30, spanMs: 3 * HOUR - 60_000 }) } })
  await h.feed({ ms: 900 }, FULL)
  assert.deepEqual(h.kinds(), [])
})

test('기록은 한 시간에 한 번만 읽고, 기록을 지우면 다시 읽는다', async () => {
  const h = setup()
  await h.feed({ cpu: 1 }, 600)
  assert.equal(h.reads(), 1)
  await h.feed({ cpu: 1 }, 3100)
  assert.equal(h.reads(), 2)
  h.checks.cleared()
  await h.feed({ cpu: 1 }, 5)
  assert.equal(h.reads(), 3)
})

test('끊김: 한 시간 안의 세 번부터. 끊겨 있어도 말하고, 한 시간이 지나면 없다', async () => {
  const h = setup()
  h.checks.dropped('a')
  h.checks.dropped('a')
  assert.deepEqual(h.kinds(), [])
  h.links.delete('a')
  h.checks.dropped('a')
  assert.equal(h.one('drops')!.count, 3)
  await h.time.run(HOUR - 30_000)
  assert.deepEqual(h.kinds(), ['drops'])
  await h.time.run(60_000)
  assert.deepEqual(h.kinds(), [])
  assert.deepEqual(h.told, ['a', 'a'])
})

test('여러 서버가 같이 느리면 그렇다고 한다. 서버가 하나면 말하지 않는다', async () => {
  const history = Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, past(NOW, { ms: 30 })]))
  const h = setup({ ids: ['a', 'b', 'c', 'd'], history })
  const slow = { ms: 500 }
  const fine = { ms: 30 }
  // 넷 중 둘은 절반을 넘지 않는다
  await h.feed({ a: slow, b: slow, c: fine, d: fine }, FULL)
  assert.equal(h.one('slow', 'a')!.shared, undefined)
  h.told.length = 0
  await h.feed({ a: slow, b: slow, c: slow, d: fine }, FULL)
  assert.deepEqual(['a', 'b', 'c'].map((id) => h.one('slow', id)!.shared), [true, true, true])
  // 이미 켜져 있던 서버에도 알린다
  assert.ok(h.told.includes('a'))

  const alone = setup({ history: { a: history['a']! } })
  await alone.feed(slow, FULL)
  assert.equal(alone.one('slow')!.shared, undefined)
})

test('같이 느림의 셈: 둘 이상이고 절반을 넘을 때. 네트워크가 아닌 것은 세지 않는다', () => {
  const of = (bad: string[], kind: CheckKind = 'slow') => (id: string) => (bad.includes(id) ? [{ kind }] : [])
  assert.equal(sharedTrouble(['a'], of(['a'])), false)
  assert.equal(sharedTrouble(['a', 'b'], of(['a'])), false)
  assert.equal(sharedTrouble(['a', 'b'], of(['a', 'b'])), true)
  assert.equal(sharedTrouble(['a', 'b', 'c'], of(['a', 'b'], 'loss')), true)
  assert.equal(sharedTrouble(['a', 'b', 'c', 'd'], of(['a', 'b'])), false)
  assert.equal(sharedTrouble(['a', 'b'], of(['a', 'b'], 'cpu')), false)
})

test('방금 끊긴 서버도 같이 센다. 5분이 지나면 세지 않는다', async () => {
  const h = setup({ ids: ['a', 'b'] })
  for (const id of ['a', 'b']) h.links.delete(id)
  for (let i = 0; i < 3; i++) for (const id of ['a', 'b']) h.checks.dropped(id)
  assert.deepEqual([h.one('drops', 'a')!.shared, h.one('drops', 'b')!.shared], [true, true])
  await h.time.run(6 * 60_000)
  assert.equal(h.one('drops', 'a')!.shared, undefined)
})

test('접속 정보를 고치면 끊김까지 잊는다', () => {
  const h = setup()
  for (let i = 0; i < 3; i++) h.checks.dropped('a')
  h.checks.reset('a')
  assert.deepEqual(h.kinds(), [])
})

test('접속하는 곳을 바꾼 뒤에는 옛 서버의 기록으로 판단하지 않는다', async () => {
  const change = NOW - HOUR
  const lines: Line[] = []
  for (let at = change - 6 * DAY; at < change; at += 600_000) lines.push({ at, intervalMin: 10, values: { responseMs: 5 }, ...(at % HOUR === 0 && { disks: [['/', (300 + (20 * (at - change + 6 * DAY)) / DAY) * GB, 450 * GB]] }) })
  lines.push({ at: change, intervalMin: 1, values: {}, moved: true })
  const h = setup({ history: { a: lines } })
  h.checks.disks('a', [{ mount: '/', total: 450 * GB, used: 20 * GB, available: 430 * GB }])
  await h.feed({ ms: 120 }, 2 * FULL)
  assert.deepEqual(h.kinds(), [])
})

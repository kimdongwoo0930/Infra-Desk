// 끊긴 일에 다시 붙는 것의 세기. 서버 없이 가짜 reader와 손으로 넘기는 시계로
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { containerDetachedKeepSec, containerReattachTries } from '../../src/main/config/containers'
import { createDetached, type Collector, type Job } from '../../src/main/containers/detached'
import type { ComposeRunning, Place } from '../../src/main/containers/reader'
import type { Lost } from '../../src/shared/models/containers'

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function ready(root = false) {
  let now = 0
  let timer: (() => void) | undefined
  const clock = { now: () => now, mono: () => now, after: (_: number, work: () => void) => ((timer = work), () => void (timer === work && (timer = undefined))) }
  const attached: object[] = []
  const reader = () => {
    const one = { attach: async () => (attached.push(one), { state: 'failed' as const }) }
    return one
  }
  const live: { reader: ReturnType<typeof reader> | undefined } = { reader: reader() }
  const detached = createDetached({ watch: () => ({ compose: () => live.reader, serverKey: () => 'one' }) as never, clock })
  const lost: (Lost | undefined)[] = []
  const ends: unknown[] = []
  const job: Job = { serverId: 'a', server: 'one', into: { lines: [], dropped: 0 }, changed: () => {}, lost: (state) => void lost.push(state), finish: (end) => void ends.push(end ?? 'unknown') }
  const running = { done: Promise.resolve(undefined), place: () => ({ dir: '/tmp/infradesk-pull.abcd', root }) as Place } as unknown as ComposeRunning
  detached.follow('k', job, running, { end: () => {} } as Collector)
  /** 걸어 둔 것이 있으면 한 번 */
  const pass = async (ms = 10_000): Promise<void> => {
    now += ms
    const work = timer
    timer = undefined
    work?.()
    await tick()
  }
  return { detached, live, reader, attached, lost, ends, pass, waiting: () => timer !== undefined }
}

test('붙어 있는데 안 되는 것은 몇 번 뒤에 멈추고, 연결이 새로 붙으면 다시 센다', async () => {
  const s = ready()
  await tick()
  for (let i = 0; i < containerReattachTries + 3; i++) await s.pass()
  assert.equal(s.attached.length, containerReattachTries)
  assert.equal(s.lost.at(-1), 'held')
  s.detached.sync()
  await tick()
  assert.equal(s.attached.length, containerReattachTries, '연결이 바뀐 것이 없으면 그대로')
  s.live.reader = undefined
  s.detached.sync()
  await tick()
  assert.equal(s.lost.at(-1), 'waiting')
  s.live.reader = s.reader()
  for (let i = 0; i < containerReattachTries + 3; i++) await s.pass()
  assert.equal(s.attached.length, containerReattachTries * 2)
  assert.deepEqual(s.ends, [])
})

test('root의 것은 연결이 새로 붙어도 다시 세지 않는다', async () => {
  const s = ready(true)
  await tick()
  for (let i = 0; i < containerReattachTries + 1; i++) await s.pass()
  s.live.reader = s.reader()
  s.detached.sync()
  await tick()
  assert.equal(s.attached.length, containerReattachTries)
})

test('서버가 결과를 두는 시간이 지난 뒤에도 안 되면 끝을 모른다', async () => {
  const s = ready()
  await tick()
  await s.pass((containerDetachedKeepSec + 1) * 1000)
  assert.deepEqual(s.ends, ['unknown'])
  s.detached.sync()
  await tick()
  assert.equal(s.attached.length, 1)
})

test('연결이 없는 동안의 다시 붙기도 서버가 결과를 두는 시간이 지나면 그만하고, 다시 붙으면 한 번 본다', async () => {
  const s = ready()
  await tick()
  s.live.reader = undefined
  await s.pass()
  assert.ok(s.waiting())
  await s.pass(containerDetachedKeepSec * 1000)
  assert.equal(s.waiting(), false)
  assert.deepEqual([s.ends, s.attached.length], [[], 0])
  s.live.reader = s.reader()
  s.detached.sync()
  await tick()
  assert.deepEqual([s.ends, s.attached.length], [['unknown'], 1])
})

test('해 보는 동안 연결이 새로 붙으면 간격을 기다리지 않고 바로 다시 해 본다', async () => {
  const s = ready()
  await tick()
  const second = s.reader()
  const first = s.live.reader!
  const attach = first.attach
  first.attach = async () => {
    s.live.reader = second
    return attach()
  }
  s.detached.sync()
  await tick()
  assert.deepEqual(s.attached, [first, second])
})

for (const root of [false, true])
  test(`${root ? 'root: ' : ''}붙자마자 새 출력 없이 또 끊기는 것이 되풀이되면 그만한다`, async () => {
    const s = ready(root)
    await tick()
    let times = 0
    s.live.reader!.attach = (async () => (times++, { state: 'started', done: Promise.resolve(undefined), place: () => ({ dir: '/tmp/infradesk-pull.abcd', root }) })) as never
    for (let i = 0; i < containerReattachTries * 3; i++) await s.pass()
    assert.equal(times, containerReattachTries)
    assert.equal(s.lost.at(-1), 'held')
    s.detached.sync()
    await tick()
    assert.equal(times, containerReattachTries)
  })

test('관리자 비밀번호를 넣으면 기다리던 root의 것을 이어 붙고, 그사이의 [결과 보기]도 같은 답을 받는다', async () => {
  const s = ready(true)
  await tick()
  let open = false
  let times = 0
  s.live.reader!.attach = (async () => (times++, open ? { state: 'started', done: new Promise(() => {}), place: () => undefined } : { state: 'password' })) as never
  await s.pass()
  assert.equal(s.lost.at(-1), 'password')
  open = true
  s.detached.unlocked('b')
  assert.equal(times, 1)
  s.detached.unlocked('a')
  assert.deepEqual(await s.detached.resume('k'), { state: 'started' })
  assert.deepEqual(await s.detached.resume('k'), { state: 'started' })
  assert.equal(times, 2)
  assert.equal(s.lost.at(-1), undefined)
})

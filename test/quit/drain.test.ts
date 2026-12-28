// [전송 끝나면 끄기]가 무엇을 기다리고 언제 끄는지
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createDrain, type Work } from '../../src/main/quit/drain'
import type { Transfer } from '../../src/shared/models/transfer'

const line = (id: number, state: Transfer['state'], more: Partial<Transfer> = {}): Transfer => ({ id, serverId: `s${id}`, direction: 'upload', name: `f${id}`, isFolder: false, files: 1, filesDone: 0, bytes: 10, bytesDone: 0, state, ...more })

const POLL = 5
const later = (): Promise<void> => new Promise((done) => setTimeout(done, POLL * 6))

function setup(t: TestContext, work: Partial<Work>) {
  const now: Work = { lines: [], copies: 0, removes: 0, ...work }
  const seen = { quit: 0, changed: 0 }
  const drain = createDrain(() => now, () => void seen.quit++, POLL, () => void seen.changed++)
  t.after(() => drain.stop())
  return { now, seen, drain }
}

test('전부터 있던 실패·멈춤·물음 줄은 보지 않고, 돌던 것이 끝나면 끈다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'stopped', { left: 1 }), line(2, 'paused'), line(3, 'asking'), line(4, 'running')] })
  drain.start()
  assert.deepEqual(drain.take(), { waiting: { left: 1, offline: false } })
  await later()
  assert.equal(seen.quit, 0)
  now.lines = [...now.lines.slice(0, 3), line(4, 'done')]
  await later()
  assert.deepEqual([seen.quit, drain.waiting()], [1, false])
})

test('도중에 시작한 줄과, 다시 돌기 시작한 옛 줄도 기다린다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'running'), line(2, 'stopped', { left: 1 })] })
  drain.start()
  now.lines = [line(1, 'done'), line(2, 'running'), line(3, 'waiting')]
  await later()
  assert.deepEqual([seen.quit, drain.take().waiting?.left], [0, 2])
  now.lines = [line(1, 'done'), line(2, 'done'), line(3, 'done')]
  await later()
  assert.equal(seen.quit, 1)
})

test('취소하거나 지운 줄은 끝난 것으로 친다. 덮어쓰기를 마치는 중이면 기다린다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'running'), line(2, 'running')] })
  drain.start()
  now.lines = [line(1, 'cancelled'), line(2, 'running', { finishing: true })]
  await later()
  assert.equal(seen.quit, 0)
  now.lines = [line(1, 'cancelled')]
  await later()
  assert.equal(seen.quit, 1)
})

for (const [name, broken] of [['실패한 줄', line(2, 'stopped')], ['물음', line(2, 'asking')], ['눌러야 하는 멈춤', line(2, 'paused', { message: '공간이 부족해요' })]] as const) {
  test(`${name}이 생기면 끄지 않고 기다림을 풀고, 한 번만 알린다`, async (t) => {
    const { now, seen, drain } = setup(t, { lines: [line(1, 'running'), line(2, 'running')] })
    drain.start()
    now.lines = [line(1, 'running'), broken]
    await later()
    assert.deepEqual([seen.quit, drain.waiting()], [0, false])
    assert.deepEqual(drain.take(), { waiting: null, failed: { kind: 'transfer', count: 1, serverId: 's2' } })
    assert.deepEqual(drain.take(), { waiting: null })
    // 남은 것이 끝나도 끄지 않는다
    now.lines = [line(1, 'done'), broken]
    await later()
    assert.equal(seen.quit, 0)
  })
}

test('끊겼다가 이어지면 계속 기다린다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'running')] })
  drain.start()
  now.lines = [line(1, 'paused', { auto: true })]
  await later()
  assert.deepEqual(drain.take(), { waiting: { left: 1, offline: true } })
  now.lines = [line(1, 'running')]
  await later()
  assert.deepEqual(drain.take(), { waiting: { left: 1, offline: false } })
  now.lines = [line(1, 'done')]
  await later()
  assert.equal(seen.quit, 1)
})

test('복사와 삭제만 돌아도 끝나기를 기다린다', async (t) => {
  const { now, seen, drain } = setup(t, { copies: 1, removes: 1 })
  drain.start()
  now.copies = 0
  await later()
  assert.deepEqual([seen.quit, drain.take().waiting?.left], [0, 1])
  now.removes = 0
  await later()
  assert.equal(seen.quit, 1)
})

test('그만두면 끄지 않고, 다시 고르면 그때의 것을 다시 본다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'running')] })
  drain.start()
  drain.stop()
  now.lines = [line(1, 'done'), line(2, 'stopped')]
  await later()
  assert.deepEqual([seen.quit, drain.waiting()], [0, false])
  now.lines = [...now.lines, line(3, 'running')]
  drain.start()
  drain.start()
  now.lines = [line(1, 'done'), line(2, 'stopped'), line(3, 'done')]
  await later()
  assert.equal(seen.quit, 1)
})

for (const [name, broken] of [['실패', line(1, 'stopped')], ['물음', line(1, 'asking')], ['눌러야 하는 멈춤', line(1, 'paused', { message: '공간이 부족해요' })]] as const) {
  test(`끄기 창이 떠 있는 동안 ${name}이 된 줄은 끄지 않고 알린다`, async (t) => {
    const { now, seen, drain } = setup(t, { lines: [line(1, 'running'), line(2, 'stopped')] })
    drain.mark()
    now.lines = [broken, line(2, 'stopped')]
    drain.start()
    await later()
    assert.deepEqual([seen.quit, drain.take().failed], [0, { kind: 'transfer', count: 1, serverId: 's1' }])
  })
}

test('묻는 동안 다 끝났으면 바로 끈다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'running')] })
  drain.mark()
  now.lines = [line(1, 'done')]
  drain.start()
  assert.equal(seen.quit, 1)
})

test('살펴보는 중이거나 같은 이름을 묻는 동안은 끄지 않는다', async (t) => {
  const { now, seen, drain } = setup(t, { lines: [line(1, 'running')] })
  drain.start()
  now.lines = [line(1, 'done')]
  now.choosing = 1
  await later()
  assert.deepEqual([seen.quit, drain.take().waiting?.left], [0, 1])
  now.choosing = 0
  await later()
  assert.equal(seen.quit, 1)
})

const nothing = { count: 0, serverId: '', message: '' }
for (const kind of ['copy', 'remove'] as const) {
  test(`기다리는 동안 ${kind}가 실패하면 끄지 않고 알린다. 전에 실패한 것은 보지 않는다`, async (t) => {
    const before = { count: 2, serverId: 'old', message: '예전 것' }
    const { now, seen, drain } = setup(t, { copies: 1, failed: { copy: nothing, remove: nothing, [kind]: before } })
    drain.mark()
    drain.start()
    await later()
    assert.equal(drain.waiting(), true)
    now.copies = 0
    now.failed = { copy: nothing, remove: nothing, [kind]: { count: 3, serverId: 's', message: '권한이 없어요' } }
    await later()
    assert.deepEqual([seen.quit, drain.take().failed], [0, { kind, count: 1, serverId: 's', message: '권한이 없어요' }])
  })
}

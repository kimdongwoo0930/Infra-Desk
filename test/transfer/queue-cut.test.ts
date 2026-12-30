// 연결이 닫히면 도는 일이 끝나기를 기다리지 않고 멈춘다. 상자 서버만
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createQueue, type Work } from '../../src/main/ssh/transfer/queue'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

test('멈춤 신호를 받기 전에는 끝나지 않는 파일이 있어도 연결이 끊기면 모두 멈추고, 다시 연결되면 이어 해서 끝난다', { skip: skipBoxed, timeout: 150_000 }, async (t) => {
  const s = await boxed(t, {}, { slow: {} })
  let tries = 0
  /** 첫 번째에는 멈춤 신호가 올 때까지 매달린다 */
  const work = (name: string): Work => ({
    direction: 'download',
    name,
    isFolder: false,
    sizes: [1],
    slots: { per: 'channel', count: 1, chunk: 1 },
    folders: async () => {},
    file: (_index, { signal }) =>
      ++tries > 1 ? Promise.resolve() : new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })),
    where: () => name,
    reason: () => 'x',
    failedMany: () => 'x'
  })
  const queue = createQueue({ data: s.data, log: { record: () => {} }, holdAwake: () => () => {}, reveal: () => {}, changed: () => {}, connect: s.connect, idleMs: () => 60_000, filesPerServer: 1, filesPerChannel: 1 })
  t.after(() => queue.closeAll())
  const look = ok(
    await queue.look(s.id, async () => ({
      ok: true,
      value: { value: { items: [], same: [] } as never, checkName: async () => null, resolve: () => ({ ok: true, works: [work('a'), work('b')] }), room: async () => ({ ok: true, value: undefined }) }
    }))
  )
  ok(await queue.start(s.id, look.ticket, []))
  const states = (): string => queue.list().map((line) => line.state).join()
  await until(() => tries === 1, '매달림', 20_000)
  s.proxy!.cut()
  await until(() => states() === 'paused,paused', `모두 멈춤(${states()})`, 10_000)
  queue.connected(s.id)
  await until(() => states() === 'done,done', `이어 함(${states()})`, 20_000)
  assert.equal(tries, 3)
})

for (const asked of [false, true]) {
  const name = asked
    ? '늦게 끝나는 파일을 기다리는 동안 사용자가 [이어서 하기]를 누르면 사용자가 시킨 로그인이 나간다'
    : '늦게 끝난 파일 뒤의 저절로 이어 하기는, 조회 연결이 없으면 로그인하지 않고 멈춰 있다'
  test(name, { skip: skipBoxed, timeout: 150_000 }, async (t) => {
    const s = await boxed(t, {}, { slow: {} })
    const logins: string[] = []
    const via =
      (who: string): typeof s.connect =>
      (server, more) => (logins.push(who), s.connect(server, more))
    let tries = 0
    let release = (): void => {}
    // 처음에는 멈춤 신호를 듣지 않는다(매달린 디스크)
    const work: Work = {
      direction: 'download',
      name: 'a',
      isFolder: false,
      sizes: [1],
      slots: { per: 'channel', count: 1, chunk: 1 },
      folders: async () => {},
      file: () => (++tries > 1 ? Promise.resolve() : new Promise((_, reject) => (release = () => reject(new Error('late'))))),
      where: () => 'a',
      reason: () => 'x',
      failedMany: () => 'x'
    }
    let online = true
    const queue = createQueue({ data: s.data, log: { record: () => {} }, holdAwake: () => () => {}, reveal: () => {}, changed: () => {}, connect: via('user'), quietConnect: via('quiet'), online: () => online, retryMs: [60_000], idleMs: () => 60_000, filesPerServer: 1, filesPerChannel: 1 })
    t.after(() => queue.closeAll())
    const look = ok(
      await queue.look(s.id, async () => ({
        ok: true,
        value: { value: { items: [], same: [] } as never, checkName: async () => null, resolve: () => ({ ok: true, works: [work] }), room: async () => ({ ok: true, value: undefined }) }
      }))
    )
    ok(await queue.start(s.id, look.ticket, []))
    const state = (): string => queue.list()[0]!.state
    await until(() => tries === 1, '매달림', 20_000)
    logins.length = 0
    s.proxy!.cut()
    await stops(() => state() === 'paused', '멈춤', 10_000)
    queue.connected(s.id)
    if (asked) {
      ok(queue.resume(queue.list()[0]!.id))
      // 뒤에 온 저절로 이어 하기가 사용자가 시킨 것을 바꾸지 않는다
      queue.connected(s.id)
    }
    online = false
    release()
    if (asked) {
      await until(() => state() === 'done', `이어 함(${state()})`, 20_000)
      assert.deepEqual(logins, ['user'])
      return
    }
    await sleep(1000)
    assert.deepEqual([state(), logins, tries], ['paused', [], 1])
    online = true
    queue.connected(s.id)
    await until(() => state() === 'done', `이어 함(${state()})`, 20_000)
    assert.deepEqual(logins, ['quiet'])
  })
}

// 연결이 닫히면 도는 일이 끝나기를 기다리지 않고 멈춘다. 상자 서버만
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createQueue, type Work } from '../../src/main/ssh/transfer/queue'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'

test('멈춤 신호를 받기 전에는 끝나지 않는 파일이 있어도 연결이 끊기면 모두 멈추고, 다시 연결되면 이어 해서 끝난다', { skip: skipBoxed, timeout: 60_000 }, async (t) => {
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

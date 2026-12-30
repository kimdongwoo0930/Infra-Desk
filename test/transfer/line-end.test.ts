// 목록(queue.ts)이 정하는 것: 줄의 끝, 저절로 하는 로그인. 파일마다의 일은 꾸민 것이고 연결만 진짜(상자 sshd)다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createQueue, type Work } from '../../src/main/ssh/transfer/queue'
import { Interrupted } from '../../src/main/ssh/transfer/resume/signals'
import { ok } from '../helpers/files'
import { skipBoxed } from '../helpers/boxed-sshd'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

const fake = (name: string, file: Work['file'], ended: Work['ended']): Work => ({
  direction: 'upload',
  name,
  isFolder: false,
  sizes: [1],
  slots: { per: 'server', count: 4, chunk: 1 },
  folders: async () => {},
  file,
  where: () => name,
  reason: () => '실패',
  failedMany: () => '실패',
  ended
})

/** 덮어쓰기에 들어간 줄(cover)과, 그 뒤에 끊겨서 모든 줄을 멈추게 하는 줄 */
async function pausedWhileCovering(t: TestContext, left?: string) {
  const s = await boxed(t)
  const queue = createQueue({ data: s.data, log: { record: () => {} }, connect: s.connect, holdAwake: () => () => {}, reveal: () => {}, changed: () => {}, notifyMs: 0 })
  t.after(() => queue.closeAll())
  const cover = { done: () => {}, fail: (_: unknown) => {} }
  let ended = 0
  const send = async (work: Work): Promise<number> => {
    const look = ok(await queue.look(s.id, async () => ({ ok: true, value: { value: { files: 1 } as never, checkName: async () => null, resolve: () => ({ ok: true, works: [work] }), room: async () => ({ ok: true, value: undefined }) } })))
    return ok(await queue.start(s.id, look.ticket, []))[0]!
  }
  const id = await send({
    ...fake(
      'cover',
      async (_, context) => {
        if (left) context.keep({ temp: '/x', mark: 1, size: 1, modifiedAt: 1, replacing: true })
        context.finishing(true)
        return { later: new Promise<void>((done, fail) => Object.assign(cover, { done, fail })) }
      },
      () => void ended++
    ),
    ...(left && { discard: () => left })
  })
  const line = () => queue.list().find((one) => one.id === id)!
  await until(() => line().finishing === true, '덮어쓰기에 들어감')
  await send(fake('cut', async () => Promise.reject(Object.assign(new Error(), { kind: 'disconnected' })), undefined))
  await stops(() => line().state === 'paused', '멈춤')
  assert.deepEqual([line().finishing, ended], [true, 0])
  return { queue, id, cover, line, ended: () => ended }
}

test('멈춘 줄의 덮어쓰기가 다 끝났으면 멈춤이 아니라 완료다', { skip: skipBoxed }, async (t) => {
  const s = await pausedWhileCovering(t)
  s.cover.done()
  await until(() => s.line().state === 'done', '완료')
  assert.deepEqual([s.line().filesDone, s.line().finishing, s.line().auto, s.line().message, s.ended()], [1, undefined, undefined, undefined, 1])
})

test('멈춘 줄을 덮어쓰는 중에 취소하면, 다 덮였으면 완료', { skip: skipBoxed }, async (t) => {
  const s = await pausedWhileCovering(t)
  s.queue.cancel(s.id)
  s.cover.done()
  await until(() => s.line().state === 'done', '완료')
  assert.equal(s.ended(), 1)
})

test('멈춘 줄을 덮어쓰는 중에 취소하면, 덮지 못했으면 취소', { skip: skipBoxed }, async (t) => {
  const s = await pausedWhileCovering(t)
  s.queue.cancel(s.id)
  s.cover.fail(new Interrupted(false, '결과를 몰라요'))
  await until(() => s.line().state === 'cancelled', '취소')
  assert.deepEqual([s.line().auto, s.line().message, s.ended()], [undefined, undefined, 1])
  // 다시 연결돼도 살아나지 않는다
  s.queue.connected(s.line().serverId)
  assert.equal(s.line().state, 'cancelled')
})

test('이어 할 것이 없거나 사용자가 누른 것은 저절로 하는 로그인으로 가지 않는다', { skip: skipBoxed }, async (t) => {
  const s = await boxed(t)
  const used: string[] = []
  const queue = createQueue({
    data: s.data,
    log: { record: () => {} },
    connect: (server, signal) => (used.push('user'), s.connect(server, signal)),
    quietConnect: (server, signal) => (used.push('quiet'), s.connect(server, signal)),
    holdAwake: () => () => {},
    reveal: () => {},
    changed: () => {}
  })
  t.after(() => queue.closeAll())
  // 조회 연결이 붙었다. 이어 할 줄은 없다
  queue.connected(s.id)
  await queue.look(s.id, async (server) => {
    await queue.use(server, async () => {})
    return { ok: false, code: 'failed', message: '' }
  })
  assert.deepEqual(used, ['user'])
})

test('멈춘 줄을 덮어쓰는 중에 취소하고 결과까지 못 받으면, 남긴 새 파일을 알린다', { skip: skipBoxed }, async (t) => {
  const s = await pausedWhileCovering(t, '새 파일이 남아 있으면 서버의 /x에 있어요')
  s.queue.cancel(s.id)
  s.cover.fail(new Interrupted(false, '결과를 몰라요'))
  await until(() => s.line().state !== 'running', '끝')
  assert.deepEqual([s.line().state, s.line().message], ['stopped', '새 파일이 남아 있으면 서버의 /x에 있어요'])
})

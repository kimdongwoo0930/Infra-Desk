// 읽기는 겹치지 않고, 앞의 것과 견주며, 명령 기록에는 처음 실패만 남는다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { Target } from '../../src/main/commands/run'
import { failuresOnly } from '../../src/main/log/failuresOnly'
import type { CommandEntry } from '../../src/main/log/record'
import { createReader } from '../../src/main/monitoring/reader'
import { linuxText, UBUNTU } from './samples'

function fake() {
  const logged: CommandEntry[] = []
  const state = { sent: 0, fail: false, uptime: 100, hold: undefined as (() => void) | undefined, held: false, order: [] as string[] }
  const target = {
    server: { id: 'a', name: 'b' },
    log: failuresOnly({ record: (entry) => void logged.push(entry) }),
    connection: {
      roundTrip: async () => {
        state.order.push('roundTrip')
        return 12
      },
      channel: async () => {
        state.sent++
        state.order.push('command')
        if (state.fail) throw new Error('거절')
        const channel = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), end() {}, close() {} })
        const answer = (): void => {
          channel.emit('data', Buffer.from(linuxText(UBUNTU).replace('350735.47', String(state.uptime))))
          channel.emit('close', 0)
        }
        if (state.held) state.hold = answer
        else setImmediate(answer)
        return channel as unknown as Awaited<ReturnType<Target['connection']['channel']>>
      }
    }
  } satisfies Parameters<typeof createReader>[0]['target']
  return { reader: createReader({ target, mac: false }), state, logged }
}
const live = () => new AbortController().signal

test('응답 시간은 명령보다 먼저. 첫 읽기에는 비율이 없고 둘째에 나온다', async () => {
  const { reader, state } = fake()
  const one = await reader.fast(live())
  assert.deepEqual([one.ok, one.responseMs, one.cpu, one.network, one.retransPercent], [true, 12, undefined, undefined, undefined])
  assert.deepEqual(state.order, ['roundTrip', 'command'])
  state.uptime = 101
  const two = await reader.fast(live())
  assert.deepEqual(two.network, { rxPerSec: 0, txPerSec: 0 })
  // 너무 빨리 다시 읽으면 비율이 없고, 기준은 남아서 그다음에 나온다
  state.uptime = 101.2
  assert.equal((await reader.fast(live())).network, undefined)
  state.uptime = 101.6
  assert.ok((await reader.fast(live())).network)
})

test('읽는 중에 또 부르면 같은 읽기를 기다린다', async () => {
  const { reader, state } = fake()
  state.held = true
  const one = reader.fast(live())
  const two = reader.fast(live())
  assert.equal(one, two)
  await new Promise(setImmediate)
  state.hold!()
  await one
  assert.equal(state.sent, 1)
  state.held = false
  await reader.fast(live())
  assert.equal(state.sent, 2)
})

test('실패해도 던지지 않는다. 기록은 이어지는 실패의 처음만, 성공은 없고, 그만둔 것도 없다', async () => {
  const { reader, state, logged } = fake()
  await reader.fast(live())
  assert.equal(logged.length, 0)
  state.fail = true
  for (let i = 0; i < 3; i++) {
    const got = await reader.fast(live())
    assert.deepEqual([got.ok, got.responseMs], [false, 12])
  }
  assert.equal(await reader.slow(live()), undefined)
  // 빠른 읽기와 느린 읽기가 하나씩
  assert.deepEqual(logged.map((e) => [e.label, e.result]), [['서버 상태 읽기', 'refused'], ['디스크 사용량 읽기', 'refused']])
  state.fail = false
  await reader.fast(live())
  state.fail = true
  await reader.fast(live())
  assert.equal(logged.length, 3)

  const only: CommandEntry[] = []
  const log = failuresOnly({ record: (entry) => void only.push(entry) })
  const entry: CommandEntry = { server: { name: 's' }, requester: 'app', risk: 'read', label: 'l', command: 'c', result: 'cancelled', ms: 1 }
  log.record(entry)
  log.record({ ...entry, result: 'ok', exit: 0 })
  log.record({ ...entry, result: 'ok', exit: null })
  assert.equal(only.length, 0)
  log.record({ ...entry, result: 'ok', exit: 127 })
  log.record({ ...entry, result: 'timeout' })
  assert.deepEqual(only.map((e) => e.exit), [127])
})

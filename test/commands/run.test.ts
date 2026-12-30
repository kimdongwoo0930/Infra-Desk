// 명령 실행은 어떻게 끝나든 한 줄을 남긴다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { runCommand, type Command, type Target } from '../../src/main/commands/run'
import type { CommandEntry } from '../../src/main/log/record'

const command: Command = { label: '시험', text: 'true', requester: 'user', risk: 'change' }

function channel() {
  return Object.assign(new EventEmitter(), { stderr: new EventEmitter(), end() {}, close() {} })
}

test('성공, 거절, 너무 큼, 시간 넘김, 취소, 이미 끊긴 연결', async () => {
  const entries: CommandEntry[] = []
  // 짧은 제한은 시간 넘김을 보는 경우에만. 바쁜 컴퓨터에서 다른 경우가 걸리지 않게
  const run = async (act: (c: ReturnType<typeof channel>, stop: AbortController) => void, fail = false, timeoutMs = 10_000) => {
    const stop = new AbortController()
    const fake = channel()
    const target: Target = {
      server: { id: 'a', name: 'b' },
      log: { record: (entry) => void entries.push(entry) },
      connection: {
        channel: async () => {
          if (fail) throw new Error('secret-in-error')
          // 연 것을 받아 귀를 붙인 다음에
          setImmediate(() => act(fake, stop))
          return fake as unknown as Awaited<ReturnType<Target['connection']['channel']>>
        }
      }
    }
    await runCommand(target, command, { signal: stop.signal, timeoutMs, maxBytes: 8 })
  }

  await run((c) => {
    c.emit('data', Buffer.from('out'))
    c.emit('exit', 3)
    c.emit('close')
  })
  await run(() => {}, true)
  await run((c) => c.emit('data', Buffer.from('123456789')))
  await run(() => {}, false, 50)
  await run((_c, stop) => stop.abort())

  assert.deepEqual(
    entries.map((e) => [e.result, e.exit]),
    [['ok', 3], ['refused', undefined], ['too-big', undefined], ['timeout', undefined], ['cancelled', undefined]]
  )
  assert.deepEqual(Object.keys(entries[0]!).sort(), ['command', 'exit', 'label', 'ms', 'requester', 'result', 'risk', 'server'])
  assert.ok(!JSON.stringify(entries).includes('secret-in-error'))
})

test('끝난 명령은 출력을 쥐지 않는다. 닫히지 않는 채널에 뒤에 온 글도', async () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  // 채널은 닫아도 'close'가 오지 않아 귀가 남는다
  const fake = channel()
  const target: Target = {
    server: { id: 'a', name: 'b' },
    log: { record: () => {} },
    connection: { channel: async () => fake as unknown as Awaited<ReturnType<Target['connection']['channel']>> }
  }
  const stop = new AbortController()
  const done = runCommand(target, command, { signal: stop.signal })
  await new Promise(setImmediate)
  const send = (): WeakRef<Buffer> => {
    const data = Buffer.alloc(1024 * 1024)
    fake.emit('data', data)
    return new WeakRef(data)
  }
  const before = send()
  stop.abort()
  await done
  const after = send()
  await new Promise(setImmediate)
  gc()
  assert.deepEqual([before.deref(), after.deref()], [undefined, undefined])
  assert.ok(fake.listenerCount('data') > 0)
})

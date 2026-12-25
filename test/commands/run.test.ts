// 명령 실행은 어떻게 끝나든 한 줄을 남긴다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { runCommand, type Command, type Target } from '../../src/main/commands/run'
import type { CommandEntry } from '../../src/main/log/record'

const command: Command = { label: '시험', text: 'true', requester: 'user', risk: 'change' }

function channel() {
  return Object.assign(new EventEmitter(), { stderr: new EventEmitter(), end() {}, close() {} })
}

test('성공, 거절, 너무 큼, 시간 넘김, 취소, 이미 끊긴 연결', async () => {
  const entries: CommandEntry[] = []
  const run = async (act: (c: ReturnType<typeof channel>, stop: AbortController) => void, fail = false) => {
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
    await runCommand(target, command, { signal: stop.signal, timeoutMs: 50, maxBytes: 8 })
  }

  await run((c) => {
    c.emit('data', Buffer.from('out'))
    c.emit('exit', 3)
    c.emit('close')
  })
  await run(() => {}, true)
  await run((c) => c.emit('data', Buffer.from('123456789')))
  await run(() => {})
  await run((_c, stop) => stop.abort())

  assert.deepEqual(
    entries.map((e) => [e.result, e.exit]),
    [['ok', 3], ['refused', undefined], ['too-big', undefined], ['timeout', undefined], ['cancelled', undefined]]
  )
  assert.deepEqual(Object.keys(entries[0]!).sort(), ['command', 'exit', 'label', 'ms', 'requester', 'result', 'risk', 'server'])
  assert.ok(!JSON.stringify(entries).includes('secret-in-error'))
})

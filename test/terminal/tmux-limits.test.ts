// 나쁜 서버: 가짜 채널로 제어 모드의 글을 마음대로 보낸다. 들고 있는 것에 상한이 있다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { ClientChannel } from 'ssh2'
import { newPcId, newSessionName } from '../../src/main/commands/terminal/tmux'
import { controlEarlyEntryBytes, controlEarlyMaxBytes } from '../../src/main/config/terminal'
import { createControlParser } from '../../src/main/ssh/terminal/control'
import { createTmuxSession } from '../../src/main/ssh/terminal/tmux'

/** answer가 있으면 우리가 쓴 줄마다 그 답을 보낸다. close()에는 답하지 않는다 */
function fake(answer?: (line: string) => string[]) {
  const state = { closes: 0, number: 0 }
  const channel = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    write(text: string) {
      if (!answer) return true
      const blocks = answer(text).map((body) => {
        const guard = `1 ${++state.number} 1`
        return `%begin ${guard}\n${body}%end ${guard}\n`
      })
      setImmediate(() => channel.emit('data', Buffer.from(blocks.join(''))))
      return true
    },
    close: () => void state.closes++
  })
  const live = createTmuxSession(channel as unknown as ClientChannel, { session: newSessionName(), pc: newPcId(), pausable: true, overflow: () => {}, refilled: () => {} })
  return { channel, state, live }
}

test('여는 시간이 지나면 서버가 닫힘에 답하지 않아도 끝나고, 더 읽지 않는다', async () => {
  const { channel, state, live } = fake()
  assert.deepEqual(await live.open(80, 24, 50), { ok: false, serverExited: false })
  assert.equal(state.closes, 1)
  assert.equal(live.closed, true)
  channel.emit('data', Buffer.from('%output %0 x\n'.repeat(1000)))
})

test('칸을 알기 전에 온 빈 출력은 개수에 상한이 있고, 칸 번호가 아닌 것은 버린다', async () => {
  const { channel, live } = fake((line) => [line.startsWith('display-message') ? '%1|\n' : ''])
  const opened = live.open(80, 24, 5000)
  channel.emit('data', Buffer.from('%session-changed $0 x\n'))
  channel.emit('data', Buffer.from('%output %1 \n'.repeat(50_000) + `%output ${'x'.repeat(100_000)} y\n` + '%output %1 z\n'))
  assert.deepEqual(await opened, { ok: true, resumed: false })
  const added: number[] = []
  live.start({ add: (data) => void added.push(data.length), unacked: () => 0 })
  assert.ok(added.length <= controlEarlyMaxBytes / controlEarlyEntryBytes, `${added.length}`)
  assert.equal(added.at(-1), 1)
})

test('빈 줄만 있는 답은 줄 수에서 걸리고, 묻지 않은 답은 담지 않는다', () => {
  for (const expected of [true, false]) {
    const seen: [number, boolean][] = []
    const parser = createControlParser({ expected: () => expected, reply: ({ lines, over }) => seen.push([lines.length, over === true]), output: () => {}, attached: () => {}, overflow: () => assert.fail('overflow') })
    parser.push(Buffer.from(`%begin 1 1 1\n${'\n'.repeat(1_000_000)}%end 1 1 1\n`))
    assert.deepEqual(seen, expected ? [[0, true]] : [])
  }
})

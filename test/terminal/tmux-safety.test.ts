// tmux로 연 터미널에서는 xterm이 질의에 답하지 않는다. 진짜 xterm.js로
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import type { Terminal } from '@xterm/xterm'
import { ignoreTmuxQueries } from '../../src/renderer/src/features/terminal/tmuxSafety'

Object.assign(globalThis, { window: globalThis, self: globalThis })
const xterm = createRequire(import.meta.url)('@xterm/xterm') as { Terminal: typeof Terminal }

const write = (terminal: Terminal, data: string): Promise<void> => new Promise((done) => terminal.write(data, done))

const QUERIES = ['\x1b[c', '\x1b[0c', '\x1b[>c', '\x1b[5n', '\x1b[6n', '\x1b[?6n', '\x1b[4$p', '\x1b[?2004$p', '\x1bP$qm\x1b\\', '\x1bP$qr\x1b\\', '\x1b]4;1;?\x07', '\x1b]10;?\x07', '\x1b]11;?\x1b\\', '\x1b]12;?\x07', '\x1b]10;?;?\x07']

async function answers(filter: boolean) {
  const terminal = new xterm.Terminal({ allowProposedApi: true })
  const sent: string[] = []
  terminal.onData((data) => sent.push(data))
  const handle = filter ? ignoreTmuxQueries(terminal) : undefined
  return { terminal, sent, handle }
}

test('거르지 않으면 xterm이 답하는 질의를, 거르면 하나도 답하지 않는다', async () => {
  const plain = await answers(false)
  const filtered = await answers(true)
  for (const query of QUERIES) {
    await write(plain.terminal, query)
    await write(filtered.terminal, query)
  }
  // 색은 화면(open)이 있어야 답해서 여기서는 나머지만 센다
  assert.ok(plain.sent.length >= 7, `${plain.sent.length}: ${JSON.stringify(plain.sent)}`)
  assert.deepEqual(filtered.sent, [])

  filtered.handle!.dispose()
  await write(filtered.terminal, '\x1b[6n')
  assert.equal(filtered.sent.length, 1)
})

test('마우스, 포커스 알림, 붙여넣기 감싸기를 켜는 것은 그대로 받는다', async () => {
  const { terminal } = await answers(true)
  await write(terminal, '\x1b[?1000h\x1b[?1004h\x1b[?2004h\x1b[?1h')
  assert.equal(terminal.modes.mouseTrackingMode, 'vt200')
  assert.equal(terminal.modes.sendFocusMode, true)
  assert.equal(terminal.modes.bracketedPasteMode, true)
  assert.equal(terminal.modes.applicationCursorKeysMode, true)
})

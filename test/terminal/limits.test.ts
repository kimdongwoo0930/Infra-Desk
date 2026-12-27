// 서버의 짧은 글로 화면이 멈추지 않게 감싼 것. 진짜 xterm.js를 화면 없이 돌린다
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import type { Terminal } from '@xterm/xterm'
import { cellTextMax } from '../../src/renderer/src/config/terminal'
import { resetModes } from '../../src/renderer/src/features/terminal/reopen'
import { afterLastReset, limitServerWork } from '../../src/renderer/src/features/terminal/safety'

// xterm.js는 브라우저의 전역 이름을 본다
Object.assign(globalThis, { window: globalThis, self: globalThis })
const xterm = createRequire(import.meta.url)('@xterm/xterm') as { Terminal: typeof Terminal }

const write = (terminal: Terminal, data: string): Promise<void> => new Promise((done) => terminal.write(data, done))

function open(): Terminal {
  const terminal = new xterm.Terminal({ cols: 40, rows: 10, allowProposedApi: true })
  limitServerWork(terminal)
  return terminal
}

const screen = (terminal: Terminal): string[] =>
  Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(terminal.buffer.active.baseY + y)!.translateToString(true))

test('xterm.js는 6.0.0에 고정 (판을 올리면 감싼 함수를 다시 본다)', () => {
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(lock.packages['node_modules/@xterm/xterm'].version, '6.0.0')
})

test('맨 아랫줄 끝에서 ESC[1J를 받아도 화면이 살아 있고 위가 모두 지워진다', { timeout: 5_000 }, async () => {
  const corner = '\x1b[999;999H'
  const filled = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\r\n')
  for (const before of ['', '\x1bc', 'a\r\n'.repeat(100)]) {
    for (const erase of ['\x1b[1J', '\x1b[?1J']) {
      const terminal = open()
      await write(terminal, `${before}${filled}${corner}${erase}`)
      assert.deepEqual(screen(terminal), Array<string>(10).fill(''))
      // 같은 조각의 뒤에 온 글도 버리지 않는다
      await write(terminal, `${corner}${erase}\x1b[Hafter`)
      assert.equal(screen(terminal)[0], 'after')
    }
  }
})

test('해석하다 모르는 예외가 나도 다 그렸다고 알리고 다음 글을 그린다', { timeout: 5_000 }, async (t) => {
  const logged = t.mock.method(console, 'error', () => {})
  const terminal = open()
  terminal.parser.registerCsiHandler({ final: 'y' }, () => {
    throw new Error('모르는 예외')
  })
  await write(terminal, 'a\x1b[yb')
  await write(terminal, '\r\n한글')
  assert.equal(screen(terminal)[1], '한글')
  assert.equal(logged.mock.callCount(), 1)
})

test('아주 큰 되풀이 값도 바로 끝난다', { timeout: 20_000 }, async () => {
  const max = 2147483647
  const terminal = open()
  const started = performance.now()
  for (const final of ['L', 'M', 'S', 'T', 'I', 'Z']) await write(terminal, `abc\r\n\x1b[${max}${final}`)
  await write(terminal, `x\x1b[${max}b`)
  assert.ok(performance.now() - started < 2000)
})

test('줄이는 값이 화면 크기라 결과는 그대로다', async () => {
  const filled = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\r\n')
  for (const final of ['L', 'M', 'S', 'T']) {
    const limited = open()
    const plain = new xterm.Terminal({ cols: 40, rows: 10, allowProposedApi: true })
    for (const terminal of [limited, plain]) await write(terminal, `${filled}\x1b[3;1H\x1b[500${final}`)
    assert.deepEqual(screen(limited), screen(plain), final)
  }
  const terminal = open()
  await write(terminal, 'x\x1b[99b')
  assert.equal(screen(terminal).join(''), 'x'.repeat(100))
})

test('한 칸의 글자는 상한까지만, 한글 자모와 이모지는 그대로', async () => {
  const terminal = open()
  await write(terminal, 'a' + '\u0301'.repeat(100_000))
  const cell = (): string => terminal.buffer.active.getLine(0)!.getCell(0)!.getChars()
  assert.equal(cell().length, cellTextMax)

  for (const text of ['\u1112\u1161\u11ab', '❤\ufe0f', 'e\u0301']) {
    terminal.reset()
    await write(terminal, text)
    assert.equal(cell(), text)
  }
  terminal.reset()
  await write(terminal, '👨\u200d👩\u200d👧 끝')
  assert.equal(screen(terminal)[0], '👨\u200d👩\u200d👧 끝')
})

test('다시 연결할 때 서버가 바꾼 색을 모두 되돌린다', async () => {
  const terminal = open()
  const restored: unknown[] = []
  const handler = (terminal as unknown as { _core: { _inputHandler: { onColor(listen: (events: { type: number; index?: number }[]) => void): void } } })._core._inputHandler
  handler.onColor((events) => void restored.push(...events.filter((e) => e.type === 2).map((e) => e.index ?? 'ansi')))
  await write(terminal, resetModes)
  assert.deepEqual(restored, ['ansi', 256, 257, 258])
})

test('한 조각에 이어지는 초기화(ESC c)는 마지막 것부터만 그린다', () => {
  const after = (text: string): string => Buffer.from(afterLastReset(Buffer.from(text))).toString()
  assert.equal(after('a\x1bcb\x1bcc\x1bc d'), '\x1bc d')
  assert.equal(after('old\x1b\x00\x07c new'), '\x1b\x00\x07c new')
  // 초기화가 아닌 것: CAN·SUB가 끊음, 다른 ESC 순서, 보통 글의 c
  for (const text of ['abc', 'c', '\x1b\x18c', '\x1b(c', '\x1b[c', '한글 c', '']) assert.equal(after(text), text)
})

test('잘라 그려도 xterm의 화면이 같다', async () => {
  const sample = 'one\r\n\x1b[?1h\x1b[31mred\x1bctwo\r\n\x1b]0;title\x1bcthree \x1b[1mbold'
  const [whole, cut] = [new xterm.Terminal({ allowProposedApi: true }), new xterm.Terminal({ allowProposedApi: true })]
  await write(whole, sample)
  await write(cut, Buffer.from(afterLastReset(Buffer.from(sample))).toString())
  const shown = (terminal: Terminal) => [terminal.buffer.active.getLine(0)!.translateToString(true), terminal.buffer.active.cursorX, terminal.modes.applicationCursorKeysMode]
  assert.deepEqual(shown(cut), shown(whole))
})

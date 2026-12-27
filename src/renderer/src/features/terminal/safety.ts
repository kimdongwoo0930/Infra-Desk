// 서버가 보내는 글은 믿지 않는다. 화면 밖에 손대는 요청은 읽고 버린다
import type { Terminal } from '@xterm/xterm'
import { cellTextMax, serverRepeatMax } from '../../config/terminal'

/**
 * 0·1·2 창 제목, 8 링크(xterm의 기본은 누르면 물어보고 연다), 52 클립보드.
 * 창 조작(CSI t)은 xterm의 기본이 모두 꺼짐이라 따로 막지 않는다
 */
export const IGNORED_OSC = [0, 1, 2, 8, 52]

export function ignoreServerRequests(terminal: Pick<Terminal, 'parser'>): void {
  for (const code of IGNORED_OSC) terminal.parser.registerOscHandler(code, () => true)
}

/**
 * xterm.js 6.0.0은 아래 요청을 서버가 보낸 값만큼 그대로 되풀이해서, 글 한 줄로 화면이 멈춘다.
 * 한 칸에 붙는 글자에도 상한이 없다. 공개 API로는 값을 고칠 수 없어 비공개 함수를 감싼다
 * (판을 올리면 test/terminal/limits.test.ts가 알려 준다)
 */
const REPEATS = {
  insertLines: 'rows', // CSI L
  deleteLines: 'rows', // CSI M
  scrollUp: 'rows', // CSI S
  scrollDown: 'rows', // CSI T
  cursorForwardTab: 'cols', // CSI I
  cursorBackwardTab: 'cols', // CSI Z
  repeatPrecedingCharacter: 'none' // CSI b
} as const

type Params = { params: Int32Array }
type Line = { getString(index: number): string; addCodepointToCell(index: number, codePoint: number, width: number): void }

type Parsing = {
  eraseInDisplay(params: Params, respectProtect?: boolean): boolean
  parse(data: string | Uint8Array, promiseResult?: boolean): void | Promise<boolean>
  _parser: { reset(): void }
  _resetBufferLine(y: number, respectProtect?: boolean): void
  _dirtyRowTracker: { markDirty(y: number): void }
  _activeBuffer: { y: number }
}

/**
 * 해석기에서 예외가 나면 xterm.js 6.0.0은 그 뒤의 글을 하나도 그리지 않고, 다 그렸다는 답도 오지 않는다.
 * 아는 것은 맨 아랫줄 끝에서 ESC[1J (없는 다음 줄의 줄바꿈 표시를 지우려 한다)라 하던 일을 마저 하고,
 * 모르는 것은 해석기를 처음으로 돌려 다음 글부터 그린다. 예외가 난 조각의 남은 글은 버려진다
 */
function surviveParseErrors(handler: Parsing, redraw: () => void): void {
  const { eraseInDisplay, parse, _resetBufferLine, _dirtyRowTracker } = handler
  if (typeof eraseInDisplay !== 'function' || typeof parse !== 'function') throw new Error('xterm.js의 해석기 모양이 달라요')
  if (typeof _resetBufferLine !== 'function' || typeof _dirtyRowTracker?.markDirty !== 'function' || typeof handler._parser?.reset !== 'function')
    throw new Error('xterm.js의 해석기 모양이 달라요')

  handler.eraseInDisplay = (params, respectProtect) => {
    try {
      return eraseInDisplay.call(handler, params, respectProtect)
    } catch (error) {
      if (params.params[0] !== 1) throw error
      // 커서 줄은 지워졌고 그 위의 줄이 남았다
      for (let y = handler._activeBuffer.y - 1; y >= 0; y--) _resetBufferLine.call(handler, y, respectProtect)
      _dirtyRowTracker.markDirty(0)
      return true
    }
  }
  handler.parse = (data, promiseResult) => {
    try {
      return parse.call(handler, data, promiseResult)
    } catch (error) {
      console.error(error)
      handler._parser.reset()
      // 예외 앞에서 바뀐 줄은 다시 그리라고 알려지지 않았다
      redraw()
    }
  }
}

const limitedLines = new WeakSet<object>()

export function limitServerWork(terminal: Terminal): void {
  const core = (terminal as unknown as {
    _core: {
      _inputHandler: Record<keyof typeof REPEATS, (params: Params) => boolean>
      buffers: { normal: { lines: { get(index: number): Line } } }
    }
  })._core
  const handler = core._inputHandler
  surviveParseErrors(handler as unknown as Parsing, () => terminal.refresh(0, terminal.rows - 1))

  for (const [name, edge] of Object.entries(REPEATS) as [keyof typeof REPEATS, 'rows' | 'cols' | 'none'][]) {
    const original = handler[name]
    if (typeof original !== 'function') throw new Error(`xterm.js에 ${name}이(가) 없어요`)
    handler[name] = (params) => {
      // 화면보다 많이 밀거나 옮겨도 결과는 화면 크기만큼 한 것과 같다
      const max = edge === 'none' ? serverRepeatMax : Math.min(serverRepeatMax, terminal[edge])
      if (params.params[0] > max) params.params[0] = max
      return original.call(handler, params)
    }
  }

  // 줄은 모두 같은 클래스라 한 번만 감싼다
  const line = Object.getPrototypeOf(core.buffers.normal.lines.get(0)) as Line
  if (limitedLines.has(line)) return
  limitedLines.add(line)
  const add = line.addCodepointToCell
  line.addCodepointToCell = function (this: Line, index, codePoint, width) {
    if (this.getString(index).length < cellTextMax) add.call(this, index, codePoint, width)
  }
}

const ESC = 0x1b
const RIS_FINAL = 0x63 // c
/** ESC와 c 사이에 끼어도 초기화가 되는 것: 그 자리에서 처리되거나 버려지는 제어 글자. CAN·SUB·ESC는 끊는다 */
const passes = (byte: number): boolean => byte === 0x7f || (byte < 0x20 && byte !== 0x18 && byte !== 0x1a && byte !== ESC)

/**
 * 전체 초기화(ESC c)는 한 번에 화면과 스크롤백을 새로 만들어서, 이어 보내면 조각마다 화면이 몇 초 멈춘다.
 * 초기화 앞의 글은 어차피 지워지므로 한 조각에서는 마지막 초기화부터만 그린다
 */
export function afterLastReset(chunk: Uint8Array): Uint8Array {
  for (let at = chunk.lastIndexOf(RIS_FINAL); at > 0; at = chunk.lastIndexOf(RIS_FINAL, at - 1)) {
    let before = at - 1
    while (before >= 0 && passes(chunk[before]!)) before--
    if (before >= 0 && chunk[before] === ESC) return chunk.subarray(before)
  }
  return chunk
}

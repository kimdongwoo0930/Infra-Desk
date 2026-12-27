// 연습용 셸. 서버 없이 친 글자를 돌려준다. 끊김(drop)과 끝남(exit)도 볼 수 있다
import type { TerminalChannel, TerminalSink } from '../../../../shared/models'

export interface MockShell extends TerminalChannel {
  /** 화면이 보낸 조각 그대로. 한글이 빠지는지 눈으로 보는 칸이 쓴다 */
  onSent(cb: (pieces: string[]) => void): () => void
}

const PROMPT = '\x1b[32mme@practice\x1b[0m:\x1b[34m~\x1b[0m$ '
/** busy가 화면을 막는 시간과 그 사이 쉬는 시간 (ms) */
const BUSY_BLOCK = 60
const BUSY_REST = 10
/** 눈으로 볼 만큼만 */
const SENT_KEPT = 40

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]|\p{Emoji_Presentation}/u

const LOG = [
  '\x1b[90m[09:00:01]\x1b[0m \x1b[32mINFO\x1b[0m  서버를 켰어요',
  '\x1b[90m[09:00:12]\x1b[0m \x1b[33mWARN\x1b[0m  디스크 82% 사용 중',
  '\x1b[90m[09:00:31]\x1b[0m \x1b[31mERROR\x1b[0m 연결이 끊겼어요 🚀',
  '',
  '| 이름     | 상태 | port |',
  '|----------|------|------|',
  '| 웹서버   | 켜짐 |   80 |',
  '| database | 멈춤 | 5432 |',
  '0123456789012345678901234567',
  '가나다라마바사아자차카타파하',
  '',
  Array.from({ length: 8 }, (_, i) => `\x1b[3${i}m██\x1b[9${i}m██`).join(' ') + '\x1b[0m',
  '\x1b[1m굵게\x1b[0m \x1b[2m흐리게\x1b[0m \x1b[7m반전\x1b[0m \x1b[4m밑줄\x1b[0m \x1b[38;2;255;128;0m24비트 색\x1b[0m \x1b[48;2;40;90;160m바탕색\x1b[0m'
]

export function mockShell(): MockShell {
  let sink: TerminalSink | undefined
  const watchers = new Set<(pieces: string[]) => void>()
  let pieces: string[] = []
  let line: string[] = []
  let busy: ReturnType<typeof setInterval> | undefined

  const print = (data: string): void => sink?.data(data, () => {})

  const stopBusy = (): void => {
    clearInterval(busy)
    busy = undefined
  }

  const end = (reason: 'exit' | 'lost'): void => {
    const gone = sink
    sink = undefined
    stopBusy()
    gone?.end({ reason, at: Date.now(), ...(reason === 'exit' && { code: 0 }) })
  }

  function run(command: string): void {
    if (command === 'exit') return end('exit')
    if (command === 'drop') return end('lost')
    if (command === 'log') return print(`${LOG.join('\r\n')}\r\n`)
    if (command === 'busy') {
      if (busy) {
        stopBusy()
        return print('화면을 바쁘게 하기를 껐어요\r\n')
      }
      busy = setInterval(() => {
        const until = performance.now() + BUSY_BLOCK
        while (performance.now() < until);
      }, BUSY_BLOCK + BUSY_REST)
      return print('화면을 바쁘게 하기를 켰어요. 다시 busy를 치면 꺼요\r\n')
    }
    if (command) print('명령은 log, busy, drop, exit예요\r\n')
  }

  function type(data: string): void {
    // 방향키 같은 제어 순서는 쓰지 않는다
    for (const char of data.replace(/\x1b(\[[0-9;?]*[ -/]*[@-~]|O.)?/g, '')) {
      if (char === '\r') {
        print('\r\n')
        const command = line.join('').trim()
        line = []
        run(command)
        print(PROMPT)
      } else if (char === '\x7f') {
        const last = line.pop()
        if (last) print((WIDE.test(last) ? '\b\b  \b\b' : '\b \b'))
      } else if (char === '\x03') {
        line = []
        print(`^C\r\n${PROMPT}`)
      } else if (char >= ' ') {
        line.push(char)
        print(char)
      }
    }
  }

  return {
    async open(_size, listener) {
      if (!sink) {
        sink = listener
        // ?45h: 줄이 넘어간 뒤의 백스페이스가 윗줄로 올라가게
        print(`\x1b[?45h연습용 셸이에요. 서버에 접속하지 않아요. log, busy, drop, exit\r\n${PROMPT}`)
      }
      return { ok: true, mode: { kind: 'shell', why: 'off' } }
    },
    async send(data) {
      if (!sink) return false
      pieces = [...pieces, data].slice(-SENT_KEPT)
      watchers.forEach((cb) => cb(pieces))
      type(data)
      return true
    },
    onSent(cb) {
      watchers.add(cb)
      cb(pieces)
      return () => watchers.delete(cb)
    },
    resize() {},
    close() {
      sink = undefined
      stopBusy()
    }
  }
}

// 연습용 셸. 서버 없이 친 글자를 돌려준다. tmux로 연 것처럼 굴어서 끊김(drop) 뒤에 이어진다.
// 끝남(exit), 남은 것이 없는 다시 연결(gone), 남은 터미널 알림(left, left2)도 볼 수 있다
import type { TerminalChannel, TerminalSink } from '../../../../shared/models'
import type { MockLeftovers } from './leftovers'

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
/** 다시 연결하면 채우는 글의 길이 */
const KEPT_CHARS = 100_000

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

/** left, left2를 치면 그 서버의 알림이 뜬다. 진짜에서는 main이 서버를 보고 정한다 */
export function mockShell(serverId = '', key?: string, leftovers?: MockLeftovers, box = false): MockShell {
  let sink: TerminalSink | undefined
  /** 끊겨도 남는 화면. tmux처럼 */
  let kept = ''
  let resumable = key !== undefined
  const watchers = new Set<(pieces: string[]) => void>()
  let pieces: string[] = []
  let line: string[] = []
  let busy: ReturnType<typeof setInterval> | undefined

  const print = (data: string): void => {
    kept = (kept + data).slice(-KEPT_CHARS)
    sink?.data(data, () => {})
  }

  const stopBusy = (): void => {
    clearInterval(busy)
    busy = undefined
  }

  const end = (reason: 'exit' | 'lost'): void => {
    const gone = sink
    sink = undefined
    stopBusy()
    if (reason === 'exit') {
      resumable = false
      kept = ''
    }
    gone?.end({ reason, at: Date.now(), ...(reason === 'exit' && { code: 0 }) })
  }

  function run(command: string): void {
    if (command === 'exit') return end('exit')
    if (command === 'drop') return end('lost')
    if (command === 'gone') {
      resumable = false
      kept = ''
      return end('lost')
    }
    if (command === 'left' || command === 'left2') {
      leftovers?.add(serverId, command === 'left' ? ['python3'] : ['python3', 'sleep', 'node'])
      return print('남은 터미널 알림을 띄웠어요\r\n')
    }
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
    if (command) print('명령은 log, busy, drop, gone, left, left2, exit예요\r\n')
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
      const fresh = !sink
      sink = listener
      const mode = box ? ({ kind: 'box' } as const) : ({ kind: 'tmux', resumed: resumable } as const)
      if (!fresh) return { ok: true, mode }
      sink.mode?.(mode)
      if (resumable) {
        sink.refill?.()
        sink.data(`\x1bc${kept || PROMPT}`, () => {})
      } else {
        // ?45h: 줄이 넘어간 뒤의 백스페이스가 윗줄로 올라가게
        print(`\x1b[?45h연습용 셸이에요. 서버에 접속하지 않아요. log, busy, drop, gone, left, left2, exit\r\n${PROMPT}`)
      }
      resumable = true
      return { ok: true, mode }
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
    clear() {},
    install: async () => false,
    reopen() {},
    close() {
      sink = undefined
      stopBusy()
    }
  }
}

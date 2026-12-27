// tmux 제어 모드(-C)가 보내는 글을 읽는다. 서버는 믿지 않는다: 줄의 길이와 답의 크기에 상한이 있다.
//   %begin <때> <번호> <표시> … %end(%error) <같은 셋>   보낸 명령의 답
//   %output %<칸> <글>                                   칸의 출력. 제어 글자와 \ 는 \ooo로 온다
// 그 밖의 %줄은 판마다 달라서 session-changed만 보고 넘긴다
import { controlLineMaxBytes, controlReplyMaxBytes } from '../../config/terminal'

export interface ControlReply {
  ok: boolean
  /** 답의 줄들. 그대로의 바이트 */
  lines: Buffer[]
}

export interface ControlEvents {
  /** 우리가 보낸 명령의 답. 보낸 순서로 온다 */
  reply(reply: ControlReply): void
  /** pane은 '%3' 모양. data는 \ooo 그대로라 쓸 때 unescapeOutput으로 푼다 (버릴 글은 풀지 않는다) */
  output(pane: string, data: Buffer): void
  /** 세션에 붙었다 */
  attached(): void
  /** 상한을 넘었다. 이 뒤의 글은 읽지 않는다 */
  overflow(): void
}

export interface ControlLimits {
  lineMaxBytes?: number
  replyMaxBytes?: number
}

const NEWLINE = 0x0a
const BACKSLASH = 0x5c
const SPACE = 0x20

const octal = (byte: number | undefined): number => (byte !== undefined && byte >= 0x30 && byte <= 0x37 ? byte - 0x30 : -1)

/** \ooo를 바이트로. 한글의 UTF-8 바이트는 그대로 오므로 조각이 글자 중간에서 잘려도 화면이 이어 읽는다 */
export function unescapeOutput(data: Buffer): Buffer {
  if (!data.includes(BACKSLASH)) return data
  const out = Buffer.allocUnsafe(data.length)
  let length = 0
  for (let at = 0; at < data.length; at++) {
    if (data[at] === BACKSLASH) {
      const [a, b, c] = [octal(data[at + 1]), octal(data[at + 2]), octal(data[at + 3])]
      if (a >= 0 && b >= 0 && c >= 0) {
        out[length++] = (a << 6) | (b << 3) | c
        at += 3
        continue
      }
    }
    out[length++] = data[at]!
  }
  return out.subarray(0, length)
}

export function createControlParser(events: ControlEvents, { lineMaxBytes = controlLineMaxBytes, replyMaxBytes = controlReplyMaxBytes }: ControlLimits = {}) {
  let parts: Buffer[] = []
  let held = 0
  /** 열린 답. guard는 %begin 뒤의 숫자 셋 */
  let block: { guard: string; ours: boolean; lines: Buffer[]; bytes: number } | undefined
  let broken = false

  const fail = (): void => {
    broken = true
    parts = []
    block = undefined
    events.overflow()
  }

  function line(text: Buffer): void {
    if (block) {
      // 답 안의 글에 %end가 있어도 숫자 셋이 같아야 닫는다
      const head = text[0] === 0x25 && text.length < 80 ? text.toString('latin1') : ''
      const ok = head === `%end ${block.guard}`
      if (ok || head === `%error ${block.guard}`) {
        const { ours, lines } = block
        block = undefined
        if (ours) events.reply({ ok, lines })
        return
      }
      block.bytes += text.length + 1
      if (block.bytes > replyMaxBytes) return fail()
      // 우리 것이 아닌 답(여는 명령)은 담지 않는다. 복사해 둔다: 줄은 큰 조각의 일부다
      if (block.ours) block.lines.push(Buffer.from(text))
      return
    }
    if (text[0] !== 0x25) return
    const space = text.indexOf(SPACE)
    const name = text.toString('latin1', 0, space < 0 ? text.length : space)
    if (name === '%output') {
      const second = text.indexOf(SPACE, space + 1)
      if (second < 0) return
      events.output(text.toString('latin1', space + 1, second), text.subarray(second + 1))
    } else if (name === '%begin') {
      const guard = text.toString('latin1', space + 1)
      // 셋째 수의 마지막 비트: 이 연결이 보낸 명령이면 1. 여는 명령의 답은 0
      block = { guard, ours: (Number(guard.split(' ')[2]) & 1) === 1, lines: [], bytes: 0 }
    } else if (name === '%session-changed') events.attached()
  }

  return {
    push(data: Buffer): void {
      let from = 0
      while (!broken) {
        const end = data.indexOf(NEWLINE, from)
        if (end < 0) break
        const tail = data.subarray(from, end)
        if (held + tail.length > lineMaxBytes) return fail()
        const whole = held ? Buffer.concat([...parts, tail]) : tail
        parts = []
        held = 0
        from = end + 1
        line(whole)
      }
      if (broken || from >= data.length) return
      const rest = data.subarray(from)
      held += rest.length
      if (held > lineMaxBytes) return fail()
      parts.push(Buffer.from(rest))
    }
  }
}

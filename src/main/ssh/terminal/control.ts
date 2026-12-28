// tmux 제어 모드(-C)가 보내는 글을 읽는다. 서버는 믿지 않는다: 줄의 길이와 답의 크기에 상한이 있다.
//   %begin <때> <번호> <표시> … %end(%error) <같은 셋>   보낸 명령의 답
//   %output %<칸> <글>                                   칸의 출력. 제어 글자와 \ 는 \ooo로 온다
// 그 밖의 %줄은 판마다 달라서 session-changed만 보고 넘긴다
import { controlDrainMaxBytes, controlLineMaxBytes, controlLineMaxParts, controlReplyMaxBytes, controlReplyMaxLines, controlReplyMaxMs } from '../../config/terminal'

export interface ControlReply {
  ok: boolean
  /** 답의 줄들. 그대로의 바이트 */
  lines: Buffer[]
  /** 줄이나 답이 상한을 넘었다. lines는 비어 있다 */
  over?: true
}

export interface ControlEvents {
  /** 우리가 보낸 명령의 답. 보낸 순서로 온다 */
  reply(reply: ControlReply): void
  /** pane은 '%3' 모양. data는 \ooo 그대로라 쓸 때 unescapeOutput으로 푼다 (버릴 글은 풀지 않는다) */
  output(pane: string, data: Buffer): void
  /** 답을 기다리는 명령이 있는지. false면 그 답은 담지 않는다. 없으면 늘 기다리는 것으로 친다 */
  expected?(): boolean
  /** 세션에 붙었다 */
  attached(): void
  /** 답 밖의 줄이 상한을 넘었거나 답이 끝없이 오거나 닫히지 않는다. 이 뒤의 글은 읽지 않는다 */
  overflow(): void
}

export interface ControlLimits {
  lineMaxBytes?: number
  replyMaxBytes?: number
  replyMaxLines?: number
  drainMaxBytes?: number
  replyMaxMs?: number
  /** 답의 끝이 앞 줄에 붙어 오는 판(3.2 전). 아니면 줄 전체가 같아야 끝이다: 칸의 글이 흉내 내기 어렵게 */
  gluedEnd?: boolean
}

const NEWLINE = 0x0a
const BACKSLASH = 0x5c
const SPACE = 0x20
/** %end 줄의 가장 긴 길이 */
const END_MAX = 80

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

export function createControlParser(events: ControlEvents, { lineMaxBytes = controlLineMaxBytes, replyMaxBytes = controlReplyMaxBytes, replyMaxLines = controlReplyMaxLines, drainMaxBytes = controlDrainMaxBytes, replyMaxMs = controlReplyMaxMs, gluedEnd = false }: ControlLimits = {}) {
  let parts: Buffer[] = []
  let held = 0
  /** parts 뒤에 이어지는 아직 안 합친 조각 */
  let loose: Buffer[] = []
  /** 열린 답. guard는 %begin 뒤의 숫자 셋 */
  let block: { guard: string; ours: boolean; lines: Buffer[]; bytes: number; over?: true } | undefined
  let broken = false
  /** 열린 답의 시간 제한 */
  let overdue: NodeJS.Timeout | undefined
  /** 답 안의 너무 긴 줄. 줄이 끝날 때까지 담지 않고 흘린다 */
  let skipping = false
  /** 흘리는 줄의 끝. 답의 끝이 붙어 있는지 본다 */
  let skipped: Buffer = Buffer.alloc(0)
  const skip = (data: Buffer): void => {
    skipped = Buffer.from(Buffer.concat([skipped, data.subarray(-END_MAX)]).subarray(-END_MAX))
  }

  const fail = (): void => {
    broken = true
    parts = []
    loose = []
    shut()
    events.overflow()
  }

  function shut(): void {
    clearTimeout(overdue)
    block = undefined
  }

  /** 답에 온 것을 센다. 상한을 넘으면 담은 것을 버리고 끝(%end)까지 읽기만 한다 */
  function grow(bytes: number): void {
    block!.bytes += bytes
    if (block!.bytes > drainMaxBytes) return fail()
    if (block!.bytes > replyMaxBytes) drop()
  }

  function drop(): void {
    block!.over = true
    block!.lines = []
  }

  /**
   * 이 줄이 답의 끝이면 어디서 시작하는지. 답 안의 글에 %end가 있어도 숫자 셋이 같아야 닫는다.
   * gluedEnd면 줄 끝에 붙은 것도 끝이다: 3.0a는 capture-pane의 마지막 줄이 다음 줄로 이어지면 줄바꿈 없이 %end를 보낸다
   */
  function closing(text: Buffer, guard: string): { at: number; ok: boolean } | undefined {
    const tail = text.toString('latin1', Math.max(0, text.length - END_MAX))
    for (const [mark, ok] of [['%end ', true], ['%error ', false]] as const) {
      if (tail.endsWith(mark + guard) && (gluedEnd || text.length === mark.length + guard.length)) return { at: text.length - mark.length - guard.length, ok }
    }
    return undefined
  }

  /** 우리 것이 아닌 답(여는 명령)은 담지 않는다. 복사해 둔다: 줄은 큰 조각의 일부다 */
  function keep(text: Buffer): void {
    grow(text.length + 1)
    if (!block?.ours || block.over) return
    // 빈 줄은 byte가 없어도 담는 자리를 쓴다
    if (block.lines.length >= replyMaxLines) drop()
    else block.lines.push(Buffer.from(text))
  }

  function line(text: Buffer): void {
    if (block) {
      const end = closing(text, block.guard)
      if (!end) return keep(text)
      if (end.at > 0) keep(text.subarray(0, end.at))
      // keep에서 버리는 상한을 넘었으면 닫혔다
      if (!block) return
      const { ours, lines, over } = block
      shut()
      if (ours) events.reply({ ok: end.ok, lines, ...(over && { over }) })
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
      block = { guard, ours: (Number(guard.split(' ')[2]) & 1) === 1 && (events.expected?.() ?? true), lines: [], bytes: 0 }
      overdue = setTimeout(fail, replyMaxMs)
    } else if (name === '%session-changed') events.attached()
  }

  /** 줄이 상한을 넘었다. 답 안이면 그 답만 버리고, 밖이면 읽기를 끝낸다 */
  function tooLong(bytes: number): void {
    if (!block) return fail()
    skipping = true
    skipped = Buffer.alloc(0)
    parts = []
    loose = []
    held = 0
    drop()
    grow(bytes)
  }

  return {
    /** 채널이 닫혔다. 이 뒤의 글은 읽지 않는다 */
    close(): void {
      broken = true
      parts = []
      loose = []
      shut()
    },
    push(data: Buffer): void {
      let from = 0
      while (!broken) {
        const end = data.indexOf(NEWLINE, from)
        if (end < 0) break
        const tail = data.subarray(from, end)
        from = end + 1
        if (!skipping && held + tail.length > lineMaxBytes) tooLong(held + tail.length)
        else if (skipping) grow(tail.length + 1)
        if (skipping) {
          skipping = false
          skip(tail)
          if (block && closing(skipped, block.guard)) line(skipped)
          continue
        }
        if (broken) return
        const whole = held ? Buffer.concat([...parts, ...loose, tail]) : tail
        parts = []
        loose = []
        held = 0
        line(whole)
      }
      if (broken || from >= data.length) return
      const rest = data.subarray(from)
      if (skipping) {
        skip(rest)
        return grow(rest.length)
      }
      held += rest.length
      if (held > lineMaxBytes) return tooLong(held)
      loose.push(Buffer.from(rest))
      // 합친 것은 다시 합치지 않는다. 다 다시 합치면 긴 줄에서 복사가 제곱으로 는다
      if (loose.length >= controlLineMaxParts) {
        parts.push(Buffer.concat(loose))
        loose = []
      }
    }
  }
}

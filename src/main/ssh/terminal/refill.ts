// tmux가 읽어 준 화면으로 xterm을 처음부터 다시 채우는 글을 만든다
import { exactPane, SHELL_NAME } from '../../commands/terminal/tmux'
import type { ControlReply } from './control'

const STATE = [
  'alternate_on', 'alternate_saved_x', 'alternate_saved_y', 'cursor_x', 'cursor_y', 'cursor_flag',
  'keypad_cursor_flag', 'keypad_flag', 'mouse_standard_flag', 'mouse_button_flag', 'mouse_all_flag', 'mouse_sgr_flag',
  'bracket_paste_flag', 'history_size', 'scroll_region_upper', 'scroll_region_lower', 'pane_height',
  // 이름에 |가 있을 수 있어 마지막
  'pane_current_command'
] as const

/** 3.7 전에는 붙여넣기 감싸기를 읽을 수 없다. 앞에 셸이 있으면 켜 둔 것으로 친다 (끊긴 동안 입력 줄로 돌아왔을 수 있다) */
/**
 * 상태, 기록, 지금 화면, 가려진 화면을 한 줄로 묻는다. 한 줄이라 그 사이에 칸의 출력이 끼지 않는다.
 * 가려진 화면은 없을 수 있어 마지막이고 -q다. history는 읽을 기록 줄 수
 */
export function refillLine(session: string, history: number): string {
  const capture = `capture-pane -p -e -J -t ${exactPane(session)}`
  return [
    `display-message -p -t ${exactPane(session)} '${STATE.map((name) => `#{${name}}`).join('|')}'`,
    `${capture} -S -${Math.max(1, history)} -E -1`,
    capture,
    `${capture} -a -q`
  ].join(' ; ')
}

export const REFILL_REPLIES = 4

const join = (lines: readonly Buffer[]): Buffer => Buffer.concat(lines.flatMap((line, i) => (i ? [Buffer.from('\r\n'), line] : [line])))

/**
 * 옛 판의 -J는 줄 끝에 쓰지 않은 칸까지 빈칸으로 붙여 준다. 남으면 복사한 글과 폭을 줄였을 때의 줄바꿈이 어긋난다.
 * 바탕색·반전·밑줄·취소선이 없는 끝 빈칸만 자른다. 글자 속성은 줄을 넘어 이어지므로 차례로 읽는다
 */
function trimmer(): (line: Buffer) => Buffer {
  const painted = new Set<string>()
  return (line) => {
    // latin1은 바이트 하나가 글자 하나라 자른 뒤의 길이가 그대로 바이트 수다
    const text = line.toString('latin1')
    // tmux가 쓰는 속성은 짧다. 터무니없이 긴 것은 나누지 않는다
    for (const [, params] of text.matchAll(/\x1b\[([0-9;:]{0,128})m/g)) {
      const codes = params!.split(';')
      for (let i = 0; i < codes.length; i++) {
        const code = Number(codes[i]!.split(':')[0])
        if (code === 0) painted.clear()
        else if ((code >= 40 && code <= 48) || (code >= 100 && code <= 107)) painted.add('background')
        else if (code === 4 || code === 7 || code === 9) painted.add(String(code))
        else if (code === 49) painted.delete('background')
        else if (code === 24 || code === 27 || code === 29) painted.delete(String(code - 20))
        // 38·48·58의 뒤 숫자는 색이다
        if ((code === 38 || code === 48 || code === 58) && !codes[i]!.includes(':')) i += codes[i + 1] === '2' ? 4 : 2
      }
    }
    if (painted.size) return line
    let end = text.length
    while (end > 0 && text[end - 1] === ' ') end--
    return line.subarray(0, end)
  }
}

const count = (value: string | undefined): number => {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : 0
}

/** 기록의 답이 너무 커서 줄여서 다시 읽어야 한다 */
export const historyTooLarge = (replies: readonly ControlReply[]): boolean => replies[1]?.over === true

/** 답이 모자라면 undefined. 너무 커서 버린 답은 빈 것으로 채운다. keep이 0이면 기록을 채우지 않는다.
 * paste는 붙여넣기 감싸기를 마지막으로 본 것. tmux가 알려 주지 않으면 이것을 쓰고, 본 적이 없으면 켠다:
 * 꺼진 채 여러 줄을 붙이면 줄마다 바로 실행된다 (`sudo -s`나 `ssh`로 들어간 셸은 앞의 이름이 셸이 아니다)
 */
export function refillData(replies: readonly ControlReply[], keep: number, paste?: boolean, seen: { focus?: boolean; cursor?: number } = {}): Buffer | undefined {
  const [state, history, screen, saved] = replies
  if (!state?.ok || !history?.ok || !screen?.ok) return undefined
  const fields = state.lines[0]?.toString('utf8').split('|') ?? []
  const value = Object.fromEntries(STATE.map((name, i) => [name, fields[i] ?? ''])) as Record<(typeof STATE)[number], string>
  const command = fields.slice(STATE.length - 1).join('|')
  const on = (name: (typeof STATE)[number]): boolean => value[name] === '1'
  const at = (x: string, y: string): string => `\x1b[${count(y) + 1};${count(x) + 1}H`

  const out: (Buffer | string)[] = ['\x1bc']
  // 답마다 글자 속성은 처음부터다
  const trimmed = (lines: readonly Buffer[]): Buffer => join(lines.map(trimmer()))
  // 기록이 없으면 -E -1은 화면의 첫 줄을 준다
  if (keep > 0 && count(value.history_size) > 0 && history.lines.length) out.push(trimmed(history.lines), '\r\n')
  if (on('alternate_on')) {
    // vim 같은 전체 화면: 기록, 가려진 보통 화면, 지금 화면의 순서. 나가면 보통 화면이 돌아온다
    if (saved?.ok) out.push(trimmed(saved.lines), at(value.alternate_saved_x, value.alternate_saved_y))
    out.push('\x1b[0m\x1b[?1049h\x1b[H\x1b[2J')
  }
  out.push(trimmed(screen.lines), '\x1b[0m')

  const upper = count(value.scroll_region_upper)
  const lower = count(value.scroll_region_lower)
  if (lower > upper && (upper > 0 || lower < count(value.pane_height) - 1)) out.push(`\x1b[${upper + 1};${lower + 1}r`)
  out.push(at(value.cursor_x, value.cursor_y))

  if (on('keypad_cursor_flag')) out.push('\x1b[?1h')
  if (on('keypad_flag')) out.push('\x1b=')
  if (on('mouse_standard_flag')) out.push('\x1b[?1000h')
  if (on('mouse_button_flag')) out.push('\x1b[?1002h')
  if (on('mouse_all_flag')) out.push('\x1b[?1003h')
  if (on('mouse_sgr_flag')) out.push('\x1b[?1006h')
  if (on('bracket_paste_flag') || (value.bracket_paste_flag === '' && (paste !== false || SHELL_NAME.test(command)))) out.push('\x1b[?2004h')
  if (value.cursor_flag === '0') out.push('\x1b[?25l')
  // 앞이 셸이면 쓰지 않는다. 켠 프로그램이 끊긴 동안 끝났을 수 있고, 셸 앞에서 포커스 알림이 켜져 있으면 창을 오갈 때마다 글자가 쳐진다
  if (!SHELL_NAME.test(command)) {
    if (seen.cursor) out.push(`\x1b[${seen.cursor} q`)
    // 마지막. 켜는 순간 xterm이 지금 포커스를 알릴 수 있다
    if (seen.focus) out.push('\x1b[?1004h')
  }

  return Buffer.concat(out.map((piece) => (typeof piece === 'string' ? Buffer.from(piece, 'utf8') : piece)))
}

// tmux를 여는 명령과 끝내는 명령, 판 읽기. 명령에 끼우는 값은 모두 여기서 모양을 검사한다.
// 서버나 화면이 준 글은 넣지 않는다
import { randomBytes } from 'node:crypto'
import { terminalSizeMax, tmuxMinVersion, tmuxPausableVersion } from '../../config/terminal'
import { scrollbackLines } from '../../../shared/config/terminal'
import type { Command } from '../run'
import { BEGIN, END, PATHS, PROBE, sh, TMUX } from './common/tmux'
import { LOCALE as LINUX_LOCALE } from './linux/tmux'
import { LOCALE as MAC_LOCALE } from './mac/tmux'

export const SESSION_NAME = /^idr_[0-9a-f]{32}$/
/** 이 컴퓨터에서 만든 세션인지 가리는 난수 */
export const PC_ID = /^[0-9a-f]{32}$/

export const newSessionName = (): string => `idr_${randomBytes(16).toString('hex')}`
export const newPcId = (): string => randomBytes(16).toString('hex')

function checked(value: string, shape: RegExp): string {
  if (!shape.test(value)) throw new Error('tmux 명령에 넣을 수 없는 값이에요')
  return value
}

/** 이름이 똑같은 세션만. `=`이 없으면 이름이 그렇게 시작하는 다른 세션에 걸린다 */
export const exactSession = (name: string): string => `=${name}`
/** 칸이나 설정의 대상. 3.0a·3.2a는 `:`이 없으면 세션으로 읽지 않는다 */
export const exactPane = (name: string): string => `=${name}:`

const size = (value: number): number => {
  if (!Number.isInteger(value) || value < 1 || value > terminalSizeMax) throw new Error('터미널 크기가 틀렸어요')
  return value
}

export const TMUX_PROBE: Command = { label: 'tmux 확인', text: sh(PROBE), requester: 'app', risk: 'read' }

export type TmuxOs = 'mac' | 'linux'

export type TmuxProbe =
  /** pausable: 읽기를 멈춰도 되는 판 */
  | { ok: true; os: TmuxOs; pausable: boolean }
  | { ok: false; why: 'missing' | 'old' }

const atLeast = ([major, minor]: readonly [number, number], [wantedMajor, wantedMinor]: readonly [number, number]): boolean =>
  major > wantedMajor || (major === wantedMajor && minor >= wantedMinor)

/** `3.0a`, `3.5a`, `next-3.6` 모양. 읽지 못하면 옛 판으로 친다. 표시 사이의 글이 없으면 undefined */
export function parseProbe(stdout: string): TmuxProbe | undefined {
  const from = stdout.lastIndexOf(BEGIN)
  const to = stdout.indexOf(END, from)
  if (from < 0 || to < 0) return undefined
  const lines = stdout.slice(from + BEGIN.length, to).split('\n')
  const value = (key: string): string | undefined => lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1)
  const tmux = value('tmux')
  if (tmux === undefined) return { ok: false, why: 'missing' }
  const found = /^tmux (?:next-)?(\d{1,3})\.(\d{1,3})[a-z]?(?:-rc\d*)?\s*$/.exec(tmux)
  if (!found) return { ok: false, why: 'old' }
  const version = [Number(found[1]), Number(found[2])] as const
  if (!atLeast(version, tmuxMinVersion)) return { ok: false, why: 'old' }
  return { ok: true, os: value('kernel') === 'Darwin' ? 'mac' : 'linux', pausable: atLeast(version, tmuxPausableVersion) }
}

/**
 * 제어 모드로 붙는다. 세션이 없으면 만든다. 설정은 서버에 파일 없이 여기서 준다.
 * default-terminal은 화면(xterm.js)과 같은 것: 제어 모드는 셸이 낸 바이트를 그대로 그리고 친 키도 그대로 간다.
 * default-command의 $SHELL은 tmux가 셸에 넘길 때 풀린다. TMUX를 지워 셸 안의 tmux가 앱의 소켓을 보지 않게 한다
 */
export function openCommand(os: TmuxOs, session: string, cols: number, rows: number): Command {
  const set = (...words: (string | number)[]): string => `set ${words.join(' ')} ";"`
  const text = sh([
    PATHS,
    os === 'mac' ? MAC_LOCALE : LINUX_LOCALE,
    'd="$"',
    [
      `exec tmux -u -L infradesk -f /dev/null -C`,
      // 맨 앞. 3.2부터 tmux는 받은 명령을 기억해서, send-keys로 간 비밀번호가 show-messages에 남는다
      set('-s message-limit', 0),
      // 화면이 보여 주는 만큼만. 제어 모드에서는 그 위를 볼 길이 없고 서버의 메모리를 쓴다
      set('-g history-limit', scrollbackLines),
      set('-g status off'),
      set('-g mouse off'),
      set('-g default-terminal xterm-256color'),
      // 3.6부터 있는 설정. -q라 옛 판은 넘어간다
      set('-gq variation-selector-always-wide off'),
      set('-g default-command', '"exec env -u TMUX -u TMUX_PANE ${d}SHELL -l"'),
      `new-session -A -D -s ${checked(session, SESSION_NAME)} -x ${size(cols)} -y ${size(rows)}`
    ].join(' ')
  ])
  return { label: '터미널 열기', text, requester: 'user', risk: 'change' }
}

/** 세션들을 끝내고, 아직 남은 것의 이름을 한 줄씩 낸다 */
export function endCommand(sessions: readonly string[], requester: 'user' | 'app'): Command {
  const names = sessions.map((name) => checked(name, SESSION_NAME))
  const parts = names.map((name) => `${TMUX} kill-session -t ${exactSession(name)} 2>/dev/null; if ${TMUX} has-session -t ${exactSession(name)} 2>/dev/null; then echo ${name}; fi`)
  return { label: '터미널 끝내기', text: sh([PATHS, `echo ${BEGIN}`, ...parts, `echo ${END}`]), requester, risk: 'change' }
}

/** 끝난 것이 확인된 세션. 답이 온전하지 않으면 하나도 없다 */
export function endedSessions(stdout: string, asked: readonly string[]): string[] {
  const from = stdout.lastIndexOf(BEGIN)
  const to = stdout.indexOf(END, from)
  if (from < 0 || to < 0) return []
  const left = new Set(stdout.slice(from + BEGIN.length, to).split('\n'))
  return asked.filter((name) => !left.has(name))
}

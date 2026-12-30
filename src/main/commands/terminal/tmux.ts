// tmux를 여는 명령과 끝내는 명령, 판 읽기. 명령에 끼우는 값은 모두 여기서 모양을 검사한다.
// 서버나 화면이 준 글은 넣지 않는다
import { randomBytes } from 'node:crypto'
import { terminalSizeMax, tmuxPausableVersion } from '../../config/terminal'
import { scrollbackLines, tmuxMinVersion } from '../../../shared/config/terminal'
import type { Command } from '../run'
import { BEGIN, END, LEFTOVERS, PATHS, PROBE, PROCESSES, sh, TMUX } from './common/tmux'
import { INSTALL as LINUX_INSTALL, LOCALE as LINUX_LOCALE, OLD_DISTROS } from './linux/tmux'
import { INSTALL as MAC_INSTALL, LOCALE as MAC_LOCALE } from './mac/tmux'
import type { TmuxInstall } from '../../../shared/models'

/**
 * [tmux 설치]가 셸에 치는 글. 치다 만 줄에 섞이지 않게 줄 끝으로 가서 지우고(Ctrl+E, Ctrl+U) 넣는다.
 * Enter는 사용자가 누른다: vi 모드의 셸은 다 지우지 못해서, 남은 글이 함께 실행될 수 있다
 */
export const installKeys = (command: string): string => `\x05\x15${command}`
/** 붙여넣기 묶음으로. 셸이 묶음 안의 바이트를 글쇠로 읽지 않는다. command에는 ESC와 C1이 없어야 한다(runsWhenTyped) */
export const pasteKeys = (command: string): string => installKeys(`\x1b[200~${command}\x1b[201~`)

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
  | { ok: false; why: 'old' }
  | { ok: false; why: 'missing'; install: TmuxInstall }

const atLeast = ([major, minor]: readonly [number, number], [wantedMajor, wantedMinor]: readonly [number, number]): boolean =>
  major > wantedMajor || (major === wantedMajor && minor >= wantedMinor)

/** 저장소의 것을 설치해도 3.0보다 낮은 배포판. 모르는 배포판은 권한다 (설치한 뒤에 판을 다시 본다) */
function oldDistro(value: (key: string) => string | undefined): boolean {
  const unquoted = (key: string): string => (value(key) ?? '').replace(/["']/g, '').trim().toLowerCase()
  const id = unquoted('ID')
  const major = Number(/^\d{1,4}/.exec(unquoted('VERSION_ID'))?.[0])
  if (!major) return false
  if (id === 'ubuntu') return major <= OLD_DISTROS.ubuntu
  if (id === 'debian' || id === 'raspbian') return major <= OLD_DISTROS.debian
  // 오라클·알마·록키와 Amazon Linux 2. Fedora에서 온 것은 rhel이 아니다
  const rhel = ['rhel', 'centos', 'rocky', 'almalinux', 'ol'].includes(id) || unquoted('ID_LIKE').split(/\s+/).includes('rhel')
  return rhel && major <= OLD_DISTROS.rhel
}

function installOf(lines: readonly string[], value: (key: string) => string | undefined): TmuxInstall {
  const has = (name: string): boolean => lines.includes(`has=${name}`)
  if (value('kernel') === 'Darwin') return has(MAC_INSTALL.has) ? { ok: true, manager: MAC_INSTALL.manager, command: MAC_INSTALL.command } : { ok: false, why: 'manager' }
  const found = LINUX_INSTALL.find((entry) => has(entry.has))
  if (!found) return { ok: false, why: 'manager' }
  const root = value('uid') === '0'
  if (!root && !has('sudo')) return { ok: false, why: 'sudo' }
  if (oldDistro(value)) return { ok: false, why: 'distro' }
  return { ok: true, manager: found.manager, command: found.lines.map((line) => (root ? line : `sudo ${line}`)).join(' && ') }
}

/** `3.0a`, `3.5a`, `next-3.6` 모양. 읽지 못하면 옛 판으로 친다. 표시 사이의 글이 없으면 undefined */
export function parseProbe(stdout: string): TmuxProbe | undefined {
  const from = stdout.lastIndexOf(BEGIN)
  const to = stdout.indexOf(END, from)
  if (from < 0 || to < 0) return undefined
  const lines = stdout.slice(from + BEGIN.length, to).split('\n')
  const value = (key: string): string | undefined => lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1)
  const tmux = value('tmux')
  if (tmux === undefined) return { ok: false, why: 'missing', install: installOf(lines, value) }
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
      // 3.3부터. 켜 두면 `clear`로 지운 화면이 기록에 남아 다시 연결할 때 돌아온다. 옛 판은 -q로 넘어간다
      set('-gqw scroll-on-clear off'),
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

/** 앞에 이것만 있으면 입력을 기다리는 셸로 본다 */
export const SHELL_NAME = /^-?(?:ba|z|fi|da|a|k|c|tc)?sh$/

export const LEFTOVER_LIST: Command = { label: '남은 터미널 확인', text: sh(LEFTOVERS), requester: 'app', risk: 'read' }

/**
 * 조용한 셸을 끝낸다. 끝내는 순간 누가 붙어 있으면 둔다.
 * 남은 것의 이름을 낸다 (endedSessions로 읽는다)
 */
export function cleanupCommand(sessions: readonly string[]): Command {
  const parts = sessions.map((value) => {
    const name = checked(value, SESSION_NAME)
    return `${TMUX} if-shell -F -t ${exactPane(name)} "#{session_attached}" "" "kill-session -t ${exactSession(name)}" 2>/dev/null; if ${TMUX} has-session -t ${exactSession(name)} 2>/dev/null; then echo ${name}; fi`
  })
  return { label: '남은 터미널 정리', text: sh([PATHS, `echo ${BEGIN}`, ...parts, `echo ${END}`]), requester: 'app', risk: 'change' }
}

export interface Pane {
  session: string
  attached: boolean
  /** 서버 시계의 초 */
  activity: number
  pid: number
  /** @infradesk */
  mark: string
  command: string
}

export interface Process {
  pid: number
  ppid: number
  name: string
}

export interface Leftovers {
  /** 서버 시계의 초 */
  now: number
  panes: Pane[]
  /** 읽지 못했으면 없다 */
  processes?: Process[]
}

/** 서버의 답은 믿지 않는다. 읽을 수 없으면 undefined. tmux 서버가 없으면 칸이 없는 것이다 */
export function parseLeftovers(stdout: string, limits: { panes: number; processes: number }): Leftovers | undefined {
  // 표시는 한 줄 전체일 때만 본다. 프로그램 이름이 표시와 같은 글일 수 있다
  const all = stdout.split('\n')
  const from = all.lastIndexOf(BEGIN)
  const to = all.indexOf(END, from)
  if (from < 0 || to < 0) return undefined
  const marked = all.indexOf(PROCESSES, from)
  const split = marked < 0 || marked > to ? to : marked
  const lines = all.slice(from + 1, split)
  const now = Number(/^now=(\d{1,12})$/.exec(lines.find((line) => line.startsWith('now=')) ?? '')?.[1])
  const rc = lines.find((line) => line.startsWith('rc='))
  if (!now || !rc) return undefined
  if (rc !== 'rc=0') return lines.some((line) => /^(no server running on |error connecting to .*No such file)/.test(line)) ? { now, panes: [] } : undefined
  const panes: Pane[] = []
  for (const line of lines) {
    if (!line.startsWith('pane=')) continue
    // 칸의 줄이 상한보다 많으면 빠진 칸을 모르고 끝내게 된다
    if (panes.length >= limits.panes) return undefined
    const [session = '', attached = '', activity = '', pid = '', mark = '', ...command] = line.slice(5).split('|')
    if (!/^\d{1,12}$/.test(activity) || !/^\d{1,10}$/.test(pid)) continue
    panes.push({ session, attached: attached !== '0', activity: Number(activity), pid: Number(pid), mark, command: command.join('|') })
  }
  const processes: Process[] = []
  for (const line of all.slice(split + 1, to)) {
    const found = /^\s*(\d{1,10})\s+(\d{1,10})\s+(.*)$/.exec(line)
    if (!found) continue
    if (processes.length >= limits.processes) return { now, panes }
    processes.push({ pid: Number(found[1]), ppid: Number(found[2]), name: found[3]!.slice(0, 256) })
  }
  return processes.length ? { now, panes, processes } : { now, panes }
}

export interface Sorted {
  /** 조용한 셸. 묻지 않고 끝낸다 */
  end: string[]
  /** 조용하지만 돌고 있는 것이 있다. 알린다. 가장 최근에 출력한 것이 앞 */
  running: { session: string; program: string; quietSec: number }[]
  /** 서버에 있는 이 컴퓨터의 세션 수 */
  ours: number
}

/** 경로를 떼고 제어 글자를 지운 짧은 이름 */
function programName(value: string, max: number): string {
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()
  return (clean.slice(clean.lastIndexOf('/') + 1) || '프로그램').slice(0, max)
}

/** held는 이 앱의 탭이 쥔 것. quietSec보다 오래 조용한 것만 고른다 */
export function sortLeftovers({ now, panes, processes }: Leftovers, { pc, held, quietSec, nameMax }: { pc: string; held: (session: string) => boolean; quietSec: number; nameMax: number }): Sorted {
  const sessions = new Map<string, Pane[]>()
  for (const pane of panes) {
    if (!SESSION_NAME.test(pane.session) || pane.mark !== `v1 pc=${pc}`) continue
    sessions.set(pane.session, [...(sessions.get(pane.session) ?? []), pane])
  }
  const sorted: Sorted = { end: [], running: [], ours: sessions.size }
  const alive = new Set(processes?.map((p) => p.pid))
  for (const [session, mine] of sessions) {
    const quiet = now - mine.reduce((latest, pane) => Math.max(latest, pane.activity), -Infinity)
    if (mine.some((pane) => pane.attached) || held(session) || quiet <= quietSec) continue
    // 프로세스를 모르면 셸 뒤에서 도는 것이 있는지 모른다. 건드리지도 알리지도 않는다
    if (!processes || !mine.every((pane) => alive.has(pane.pid))) continue
    const front = mine.find((pane) => !SHELL_NAME.test(pane.command))?.command
    const child = processes.find((p) => mine.some((pane) => pane.pid === p.ppid))?.name
    const program = front ?? child
    if (program === undefined) sorted.end.push(session)
    else sorted.running.push({ session, program: programName(program, nameMax), quietSec: quiet })
  }
  sorted.running.sort((a, b) => a.quietSec - b.quietSec)
  return sorted
}

/** 끝난 것이 확인된 세션. 답이 온전하지 않으면 하나도 없다 */
export function endedSessions(stdout: string, asked: readonly string[]): string[] {
  const from = stdout.lastIndexOf(BEGIN)
  const to = stdout.indexOf(END, from)
  if (from < 0 || to < 0) return []
  const left = new Set(stdout.slice(from + BEGIN.length, to).split('\n'))
  return asked.filter((name) => !left.has(name))
}

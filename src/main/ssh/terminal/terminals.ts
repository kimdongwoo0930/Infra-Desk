// 열린 터미널들. 번호는 여기서 만들고, 만든 창만 그 번호를 다룬다. Electron을 가져오지 않는다.
// create로 번호를 받고(화면이 듣기 시작) start로 연결한다. 연결하는 동안에도 close할 수 있다.
// tmux로 연 탭은 세션 이름을 닫을 때까지 쥔다: 끝난 뒤 같은 번호로 start하면 같은 세션에 다시 붙고,
// close(×)는 세션을 끝낸다. 화면이 새로 고쳐지거나 앱이 꺼질 때는 채널만 닫아 세션이 남는다
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ClientChannel } from 'ssh2'
import type { HostKey, Server } from '../../../shared/models/server'
import type { ServerStatus } from '../../../shared/models/status'
import type { TerminalEvent, TerminalInfo, TerminalMode, TerminalStart, TmuxInstall } from '../../../shared/models/terminal'
import { openCommandChannel, runCommand } from '../../commands/run'
import type { CommandEntry, Recorder } from '../../log/record'
import { openShell, recordShell } from '../../commands/terminal/shell'
import { createTyping, type TypingLimits } from './typing'
import { endCommand, endedSessions, installKeys, newSessionName, pasteKeys, openCommand, parseProbe, TMUX_PROBE, type TmuxProbe } from '../../commands/terminal/tmux'
import { isMacOs } from '../../commands/server/mac/facts'
import { macLocale, removeEndWaitMs, terminalEndSettleMs, terminalOpenTimeoutMs, terminalsMax, tmuxEndBatch, tmuxEndTimeoutMs, tmuxInstallPollMs, tmuxInstallWaitMs, typeMaxWaitMs, typeReadyQuietMs, tmuxRetryMs } from '../../config/terminal'
import { wakeProbeMs } from '../../config/ssh'
import type { DataService } from '../../store/dataService'
import type { CheckStepOptions } from '../check/steps'
import type { SignLine } from '../connection/signLine'
import { userConnect, type Connected } from '../pool/userConnect'
import { createInput, createOutput, type OutputLimits } from './flow'
import { createLinks, type Link } from './links'
import type { ContainerShells, ShellProblem } from '../../containers/shells'
import type { VerifiedConnection } from '../connection/client'
import { createTmuxSession, type PasteState } from './tmux'

interface Terminal {
  id: string
  owner: number
  serverId: string
  size: { cols: number; rows: number }
  started: boolean
  channel?: ClientChannel
  link?: Link
  output?: ReturnType<typeof createOutput>
  input?: ReturnType<typeof createInput>
  exitCode?: number
  settling?: NodeJS.Timeout
  /** 이 탭의 tmux 세션 이름. 탭을 닫을 때까지 같다 */
  session?: string
  paste: PasteState
  /** tmux가 없어 일반 셸로 연 탭의 설치 방법 */
  install?: TmuxInstall
  /** 설치를 입력해서 생기는지 보는 중 */
  /** 설치 확인 중. end는 그만두고 그동안의 조회를 한 줄로 적는다 */
  watching?: { timer?: NodeJS.Timeout; end: () => void }
  /** tmux로 붙어 있는 동안 */
  tmux?: ReturnType<typeof createTmuxSession>
  /** 셸이 끝났거나 끊겼다. tmux 탭은 다시 start할 수 있다 */
  ended?: boolean
  /** 화면의 탭 번호. 앱을 다시 켜면 이 번호로 되살린다 */
  tab?: number
  /** 셸이 열리면 한 번 넣을 명령 */
  pending?: { command: string; label: string }
  typing?: ReturnType<typeof createTyping>
  /** 컨테이너 셸. tmux를 쓰지 않고, 화면의 탭으로 적지도 되살리지도 않는다 */
  box?: { id: string; name: string; problem?: ShellProblem }
}

/** 연 것 */
interface Opening {
  channel: ClientChannel
  mode: TerminalMode
  connection: VerifiedConnection
  tmux?: { session: string; live: ReturnType<typeof createTmuxSession>; pausable: boolean }
}

export interface TerminalsOptions {
  data: DataService
  stepOptions: Omit<CheckStepOptions, 'secrets' | 'key'>
  signLine: SignLine
  hostKeyPassed: (serverId: string, hostKey: HostKey, at: Server) => void
  send: (owner: number, event: TerminalEvent) => void
  output?: OutputLimits
  settleMs?: number
  max?: number
  /** 그 창에 터미널이 있는지가 바뀌었다(열 때는 열 때마다). 있는 동안 가려진 창의 타이머를 늦추지 않게 한다 */
  held?: (owner: number, has: boolean) => void
  /** 연결해 본 결과. failed가 없으면 성공. 서버의 상태를 다시 보라는 뜻이고 여기서 정하지 않는다 */
  looked?: (serverId: string, failed?: ServerStatus) => void
  /** tmux로 열기. 기능과 설정이 모두 켜져 있을 때만 true */
  tmux?: () => boolean
  tmuxEndMs?: number
  tmuxLimits?: Parameters<typeof createTmuxSession>[1]['limits']
  /** 그 서버의 조회 연결. 터미널 연결이 없는 탭의 세션을 끝낼 때 */
  connection?: (serverId: string) => VerifiedConnection | undefined
  /** tmux 설치를 입력한 뒤 확인하는 간격과 상한 */
  install?: { everyMs: number; waitMs: number }
  /** 시험에서 작은 값을 쓴다 */
  typing?: TypingLimits
  /** 컨테이너 셸 */
  boxes?: ContainerShells
}

const BOX_PROBLEMS: Record<Exclude<ShellProblem, 'password'>, string> = {
  gone: '지금은 없는 컨테이너예요',
  stopped: '꺼져 있는 컨테이너예요',
  sudo: '관리자 권한을 쓸 수 없어요',
  lost: '연결이 끊겼어요',
  failed: '컨테이너 셸을 열지 못했어요'
}

/** 포커스 알림, 커서 자리, 장치 속성처럼 xterm이 물음에 답하는 글만으로 된 것 */
const TERMINAL_REPLY = /^(?:\x1b\[(?:[IO]|[?>=]?[\d;]*(?:R|c|n|t|\$y))|\x1b[\]P_][^\x07\x1b]*(?:\x07|\x1b\\))+$/

export function createTerminals({ data, stepOptions, signLine, hostKeyPassed, send, output, settleMs = terminalEndSettleMs, max = terminalsMax, held, looked, tmux = () => false, tmuxEndMs = tmuxEndTimeoutMs, tmuxLimits, connection: queryConnection, install = { everyMs: tmuxInstallPollMs, waitMs: tmuxInstallWaitMs }, typing = { readyQuietMs: typeReadyQuietMs, maxMs: typeMaxWaitMs }, boxes }: TerminalsOptions) {
  const terminals = new Map<string, Terminal>()
  /** 서버 정보를 읽어 macOS라고 안 연결. 셸의 로캘을 여기에만 보낸다 */
  const macs = new WeakSet<VerifiedConnection>()
  /** 연결마다 한 번만 묻는다 */
  const probes = new WeakMap<VerifiedConnection, TmuxProbe>()
  const holds = (owner: number): boolean => [...terminals.values()].some((t) => t.owner === owner)

  async function connect(server: Server, signal: AbortSignal): Promise<Connected> {
    const made = await userConnect({ data, stepOptions, signLine, hostKeyPassed, looked }, server, signal)
    if (made.ok && made.info && isMacOs(made.info.os)) macs.add(made.connection)
    return made
  }

  const links = createLinks({
    connect,
    lost(link) {
      for (const terminal of terminals.values()) if (terminal.link === link) finish(terminal, 'lost')
    }
  })

  const logTarget = (server: Server) => ({ id: server.id, name: server.name })

  async function probe(connection: VerifiedConnection, server: Server, log = stepOptions.log): Promise<TmuxProbe | undefined> {
    const known = probes.get(connection)
    if (known) return known
    const result = await runCommand({ connection, server: logTarget(server), log }, TMUX_PROBE, { signal: new AbortController().signal })
    const found = result.ok ? parseProbe(result.stdout) : undefined
    // 쓸 수 있는 것만 기억한다. 없거나 낮으면 그 사이에 설치했을 수 있다
    if (found?.ok) probes.set(connection, found)
    return found
  }

  /** tmux로 열지 못하면 그 까닭 */
  async function openTmux(connection: VerifiedConnection, server: Server, terminal: Terminal): Promise<Opening | Extract<TerminalMode, { kind: 'shell' }>['why']> {
    terminal.install = undefined
    // 설정은 새 탭에만 적용한다. 세션이 있는 탭은 꺼도 자기 세션에 붙는다
    if (!terminal.session && !tmux()) return 'off'
    const found = await probe(connection, server)
    if (!found) return 'failed'
    if (!found.ok) {
      if (found.why === 'missing') terminal.install = found.install
      return found.why
    }
    const session = terminal.session ?? newSessionName()
    // 남은 것을 찾을 서버. 여는 중에 앱이 꺼져도 남게 열기 전에 적는다
    void data.terminal.markMade(server.id)
    for (let attempt = 0; ; attempt++) {
      const { cols, rows } = terminal.size
      const target = { connection, server: logTarget(server), log: stepOptions.log }
      const channel = await openCommandChannel(target, openCommand(found.os, session, cols, rows), terminalOpenTimeoutMs)
      if (typeof channel === 'string') {
        // 답을 못 받은 것은 서버에서 만들어졌을 수 있다. 아직 표시가 없어서 적어 두지 않으면 남는다
        if (channel !== 'refused' && !terminal.session) void data.terminal.addPendingEnd(server.id, session)
        return 'failed'
      }
      const live = createTmuxSession(channel, {
        session,
        pc: data.terminal.pcId(),
        pausable: found.pausable,
        paste: terminal.paste,
        limits: tmuxLimits,
        overflow: () => finish(terminal, 'lost'),
        refilled: () => {
          // 다시 채우는 글의 ?2004h는 우리가 지어 적은 것이다. 셸이 알린 것으로 치지 않는다
          terminal.typing?.distrust()
          send(terminal.owner, { id: terminal.id, type: 'refill' })
        }
      })
      const opened = await live.open(cols, rows, terminalOpenTimeoutMs)
      if (opened.ok) {
        // 여는 동안 크기가 바뀌었다
        if (terminal.size.cols !== cols || terminal.size.rows !== rows) live.resize(terminal.size.cols, terminal.size.rows)
        return { channel, connection, mode: { kind: 'tmux', resumed: opened.resumed }, tmux: { session, live, pausable: found.pausable } }
      }
      channel.close()
      if (!opened.serverExited || attempt > 0) {
        // 새로 만들다 만 것이 남았을 수 있다. 쓰던 세션은 건드리지 않는다
        if (!terminal.session) void data.terminal.addPendingEnd(server.id, session)
        return 'failed'
      }
      await sleep(tmuxRetryMs)
    }
  }

  /** null은 연결을 더 맺어도 열 수 없는 것 */
  async function openChannel(connection: VerifiedConnection, server: Server, terminal: Terminal): Promise<Opening | null | undefined> {
    const { box } = terminal
    if (box) {
      const got = boxes ? await boxes.open(server, connection, box.id, terminal.size, () => terminals.get(terminal.id) === terminal) : { problem: 'failed' as const }
      if ('channel' in got) return { channel: got.channel, connection, mode: { kind: 'box' } }
      if ('refused' in got) return undefined
      box.problem = got.problem
      return null
    }
    const tried = await openTmux(connection, server, terminal)
    if (typeof tried !== 'string') return tried
    // 세션이 있는 탭은 일반 셸로 열지 않는다. 하던 것이 사라진 것처럼 보인다
    if (terminal.session) return tried === 'failed' ? undefined : null
    const env = macs.has(connection) ? { LC_CTYPE: macLocale } : undefined
    const channel = await openShell({ connection, server: logTarget(server), log: stepOptions.log }, terminal.size, env)
    return channel && { channel, connection, mode: { kind: 'shell', why: tried, ...(terminal.install && { install: terminal.install }) } }
  }

  const live = (session: string): boolean => [...terminals.values()].some((t) => t.session === session)
  /** 이 앱의 탭이 쥔 세션. 끊긴 채 열려 있는 탭, 되살린 뒤 아직 연결하지 않은 탭의 것도 */
  const inUse = (session: string): boolean => live(session) || data.terminal.savedSession(session)

  /** 세션들을 끝내고, 확인된 것은 적어 둔 것에서 뺀다. 확인된 것을 준다 */
  async function endOver(connection: VerifiedConnection, server: Server, sessions: string[], requester: 'user' | 'app'): Promise<string[]> {
    const target = { connection, server: logTarget(server), log: stepOptions.log }
    const result = await runCommand(target, endCommand(sessions, requester), { signal: new AbortController().signal })
    const ended = result.ok ? endedSessions(result.stdout, sessions) : []
    if (ended.length) await data.terminal.donePendingEnds(server.id, ended)
    return ended
  }

  /** 전에 끝내지 못한 세션. 그 서버에 붙은 김에 끝낸다 */
  async function endLeftovers(connection: VerifiedConnection, server: Server): Promise<void> {
    const left = data.terminal.pendingEnds(server.id).filter((session) => !inUse(session))
    if (left.length) await endOver(connection, server, left.slice(0, tmuxEndBatch), 'app')
  }

  /**
   * × 누른 탭의 세션을 끝낸다. 붙어 있으면 그 채널로 보내고 채널이 닫히는 것이 확인이다
   * (탭이 10개라 채널을 더 못 열 때도 된다). 확인하지 못하면 적어 둔 것이 남아 다음에 끝낸다
   */
  async function endSession(terminal: Terminal, record: boolean): Promise<boolean> {
    const { session, serverId, channel, link, tmux: live } = terminal
    const server = link?.server ?? data.servers.get(serverId)
    if (!session) return true
    if (record) void data.terminal.addPendingEnd(serverId, session)
    if (live && !live.closed && channel && link) {
      const began = performance.now()
      const closed = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), tmuxEndMs)
        channel.once('close', () => {
          clearTimeout(timer)
          // 연결이 끊겨서 닫힌 것은 끝난 것이 아니다
          setTimeout(() => resolve(!link.dead), settleMs)
        })
      })
      live.kill()
      const ended = await closed
      if (server) {
        stepOptions.log.record({ server: logTarget(server), requester: 'user', risk: 'change', label: '터미널 끝내기', command: `tmux kill-session -t =${session}`, result: ended ? 'ok' : 'timeout', ms: Math.round(performance.now() - began) })
      }
      if (ended) await data.terminal.donePendingEnds(serverId, [session])
      channel.close()
      return ended
    }
    // 터미널 연결이 끊겼어도 조회 연결이 살아 있으면 지금 끝낸다
    const connection = links.connection(serverId) ?? queryConnection?.(serverId)
    return connection && server ? (await endOver(connection, server, [session], 'user')).includes(session) : false
  }

  /** tmux를 설치할 수 있는 일반 셸. 입력할 길이 있는 것만 */
  const installable = (terminal: Terminal): boolean => Boolean(terminal.input && !terminal.tmux && terminal.install?.ok)

  /**
   * 설치를 입력한 뒤 tmux가 생겼는지 본다. 조회 연결로, 거기서 채널을 더 못 열면 그 터미널의 연결로.
   * 같은 조회를 되풀이하므로 명령 기록에는 몇 번 물었는지 붙여 마지막 것 한 줄만 남긴다
   */
  function watchInstall(terminal: Terminal): void {
    if (terminal.watching) return
    const until = performance.now() + install.waitMs
    let last: CommandEntry | undefined
    let count = 0
    let ended = false
    const write = (entry: CommandEntry): void => stepOptions.log.record({ ...entry, label: `tmux 설치 확인 (${count}번)` })
    const log: Recorder = {
      record(entry) {
        // 첫 답이 오기 전에 그만뒀으면 그 답이 올 때 적는다
        const late = ended && count === 0
        last = entry
        count++
        if (late) write(entry)
      }
    }
    const watching: NonNullable<Terminal['watching']> = {
      end(): void {
        clearTimeout(watching.timer)
        ended = true
        terminal.watching = undefined
        if (last) write(last)
      }
    }
    const next = (): void => void (watching.timer = setTimeout(() => void look(), install.everyMs))
    const look = async (): Promise<void> => {
      const server = data.servers.get(terminal.serverId)
      let found: TmuxProbe | undefined
      for (const connection of [queryConnection?.(terminal.serverId), terminal.link?.connection]) {
        if (found || ended || !server || !connection) continue
        found = await probe(connection, server, log).catch(() => undefined)
      }
      // 그 사이에 셸이 끝났거나 탭을 닫았다
      if (ended) return
      const done = found && (found.ok || found.why === 'old')
      if (terminals.get(terminal.id) === terminal && installable(terminal)) {
        if (done) {
          const result = found!.ok ? 'ready' : 'old'
          // 같은 서버의 다른 일반 셸에도 알린다
          for (const other of terminals.values()) {
            if (other.serverId !== terminal.serverId || !installable(other)) continue
            send(other.owner, { id: other.id, type: 'install', result })
          }
        } else if (performance.now() < until) return next()
      }
      watching.end()
    }
    terminal.watching = watching
    next()
  }

  /** 셸이 끝났다. 터미널(탭)은 닫을 때까지 남는다 */
  function finish(terminal: Terminal, reason: 'exit' | 'lost'): void {
    const { channel, output, id, owner, exitCode } = terminal
    if (!channel) return
    // 끝난 셸의 탭은 되살리지 않는다
    if (reason === 'exit' && terminal.tab && !terminal.box) void data.terminal.dropTab(terminal.serverId, terminal.tab)
    clearTimeout(terminal.settling)
    terminal.watching?.end()
    terminal.typing?.stop()
    // 남은 글은 tmux가 있어야 풀린다
    output?.end()
    terminal.channel = terminal.input = terminal.link = terminal.tmux = undefined
    terminal.ended = true
    terminal.output = undefined
    channel.close()
    send(owner, { id, type: 'end', reason, at: Date.now(), ...(reason === 'exit' && exitCode !== undefined && { code: exitCode }) })
  }

  function wire(terminal: Terminal, { channel, tmux: opened }: Opening, link: Link): void {
    terminal.ended = false
    terminal.exitCode = undefined
    terminal.session = opened?.session ?? terminal.session
    terminal.tmux = opened?.live
    terminal.channel = channel
    terminal.link = link
    const flow = createOutput(
      channel,
      (bytes) => {
        send(terminal.owner, { id: terminal.id, type: 'data', data: bytes })
        terminal.typing?.saw(bytes)
      },
      () => {
        // 쌓인 것은 화면에 보내지 않고 버린다
        flow.stop()
        finish(terminal, 'lost')
      },
      opened ? { ...output, feed: false, pausable: opened.pausable } : output
    )
    terminal.output = flow
    const pending = terminal.pending
    if (pending) {
      terminal.typing = createTyping(
        () => typePending(terminal, pending),
        () => {
          dropPending(terminal)
          // 보이는 ASCII가 아닌 글자가 든 명령은 옛 bash에 붙여넣어도 그 글자를 글쇠로 읽는다. 복사하게 하지 않는다
          send(terminal.owner, { id: terminal.id, type: 'untyped', ...(/^[\x20-\x7e]*$/.test(pending.command) && { command: pending.command }) })
        },
        typing
      )
    }
    // 연결이 끊겨도 채널은 닫힌다. 잠깐 뒤에 연결이 살아 있는지 보고 가른다
    const closed = (): void => {
      if (terminal.channel !== channel) return
      terminal.settling = setTimeout(() => finish(terminal, link.dead ? 'lost' : 'exit'), settleMs)
    }
    channel.once('close', closed)
    if (opened) {
      // tmux의 종료 코드는 셸의 것이 아니라 넘기지 않는다
      opened.live.start(flow)
      if (opened.live.closed) closed()
      return
    }
    terminal.input = createInput(channel)
    channel.on('error', () => {})
    channel.stderr.on('error', () => {})
    channel.on('exit', (code: number | null) => (terminal.exitCode = code ?? undefined))
  }

  /** 넣으려던 것을 그만둔다 */
  function dropPending(terminal: Terminal): void {
    terminal.typing?.stop()
    terminal.pending = terminal.typing = undefined
  }

  /** 셸이 받을 때가 됐다. Enter는 누르지 않는다 */
  function typePending(terminal: Terminal, pending: NonNullable<Terminal['pending']>): void {
    const server = data.servers.get(terminal.serverId)
    terminal.pending = terminal.typing = undefined
    const keys = pasteKeys(pending.command)
    if (!server || !(terminal.tmux ? terminal.tmux.write(keys) : terminal.input?.write(keys))) return
    stepOptions.log.record({ server: logTarget(server), requester: 'user', risk: 'read', label: pending.label, command: pending.command, result: 'ok', ms: 0 })
  }

  function mine(owner: number, id: string): Terminal | undefined {
    const terminal = terminals.get(id)
    return terminal?.owner === owner ? terminal : undefined
  }

  /** end가 있으면 tmux 세션도 끝낸다. record는 끝내지 못했을 때 적어 둘지. 끝내는 중이면 끝난 것을 확인했는지를 준다 */
  function destroy(terminal: Terminal, end?: { record: boolean }): Promise<boolean> | undefined {
    terminals.delete(terminal.id)
    if (!holds(terminal.owner)) held?.(terminal.owner, false)
    clearTimeout(terminal.settling)
    terminal.watching?.end()
    terminal.typing?.stop()
    terminal.output?.stop()
    const { channel } = terminal
    const close = (): void => {
      channel?.close()
      links.leave(terminal.serverId)
    }
    // 마지막 탭이면 연결도 닫히므로, 끝난 것을 확인한 뒤에 (기다리는 시간에는 상한이 있다)
    if (end && terminal.tab && !terminal.box) void data.terminal.dropTab(terminal.serverId, terminal.tab)
    const ending = end && terminal.session ? endSession(terminal, end.record) : undefined
    // 닫은 탭의 끝남은 알리지 않는다
    terminal.channel = terminal.input = terminal.output = terminal.link = terminal.tmux = undefined
    if (ending) void ending.finally(close)
    else close()
    return ending
  }

  return {
    inUse,
    endLeftovers,
    hasTabs: (serverId: string): boolean => [...terminals.values()].some((t) => t.serverId === serverId) || data.terminal.tabs(serverId).length > 0,

    /**
     * session은 서버에 남아 있던 것을 여는 탭. 화면에서 온 값이 아니라 main이 찾은 이름이다.
     * restored는 되살린 탭. 그 번호로 적어 둔 세션에 붙는다
     */
    create(owner: number, serverId: string, cols: number, rows: number, session?: string, tab?: number, restored?: boolean, container?: string): TerminalInfo | undefined {
      const server = data.servers.get(serverId)
      if (restored && tab) session = data.terminal.tabs(serverId).find((saved) => saved.no === tab)?.session
      if (!server || terminals.size >= max || (session !== undefined && live(session))) return undefined
      const id = randomUUID()
      terminals.set(id, { id, owner, serverId, size: { cols, rows }, started: false, paste: {}, ...(session && { session }), ...(tab && { tab }), ...(container && { box: { id: container, name: boxes?.name(serverId, container) ?? container.slice(0, 12) } }) })
      links.enter(serverId)
      held?.(owner, true)
      return { id, user: server.user, host: server.host }
    },

    /** 그 탭의 셸이 열리면 command를 넣는다. 명령은 main이 정한 것이다 */
    typeWhenOpen(owner: number, id: string, command: string, label: string): void {
      const terminal = mine(owner, id)
      if (terminal && !terminal.started) terminal.pending = { command, label }
    },

    /** 한 번만. tmux로 열었던 탭은 끝난 뒤에 다시 부르면 같은 세션에 붙는다 */
    async start(owner: number, id: string): Promise<TerminalStart> {
      const terminal = mine(owner, id)
      const server = terminal && data.servers.get(terminal.serverId)
      if (!terminal || !server || (terminal.started && !(terminal.ended && terminal.session))) return { ok: false, reason: 'unknown' }
      terminal.started = true
      terminal.ended = false
      const began = performance.now()
      const target = { id: server.id, name: server.name }
      let size = terminal.size
      let made: Opening | undefined
      const opened = await links.open(server, async (connection) => {
        size = terminal.size
        const tried = await openChannel(connection, server, terminal)
        made = tried ?? undefined
        return tried === null ? null : tried?.channel
      })
      if (!opened.ok) {
        // 여는 동안 닫아서 새로 만든 세션이 남았다. 다음에 끝낸다
        if (opened.reason === 'cancelled' && made?.tmux && !terminal.session) void data.terminal.addPendingEnd(server.id, made.tmux.session)
        const { box } = terminal
        // 일반 셸의 거절은 openShell이 적었다
        if (box || opened.reason !== 'refused') recordShell(target, stepOptions.log, opened.reason === 'cancelled' ? 'cancelled' : 'refused', performance.now() - began, box?.name)
        // 실패한 번호는 버린다. 다시 연결은 새 번호로. 세션이 있는 탭은 남겨서 다시 붙을 수 있게
        if (terminals.get(id) === terminal) {
          if (terminal.session) terminal.ended = true
          else destroy(terminal)
        }
        const problem = opened.reason === 'refused' ? box?.problem : undefined
        if (problem === 'password') return { ok: false, reason: 'password' }
        return problem ? { ok: false, reason: 'box', message: BOX_PROBLEMS[problem], ...(problem === 'gone' && { gone: true as const }) } : opened
      }
      if (terminals.get(id) !== terminal) {
        // 여는 동안 닫았다. 새로 만든 세션은 끝낸다
        if (made!.tmux && !terminal.session) {
          // 끝내지 못해도 다음에 끝내게 먼저 적는다
          void data.terminal.addPendingEnd(server.id, made!.tmux.session)
          void endOver(made!.connection, server, [made!.tmux.session], 'user')
        }
        opened.channel.close()
        return { ok: false, reason: 'cancelled' }
      }
      // 첫 글보다 먼저 가야 화면이 그 글을 맞게 읽는다
      send(owner, { id, type: 'mode', mode: made!.mode })
      wire(terminal, made!, opened.link)
      if (terminal.box) {
        recordShell(target, stepOptions.log, 'ok', performance.now() - began, terminal.box.name)
        // 받는 쪽을 붙였다
        opened.channel.resume()
      }
      if (terminal.tab && !terminal.box) void data.terminal.saveTab(server.id, { no: terminal.tab, ...(made!.tmux && { session: made!.tmux.session }) })
      if (made!.tmux) void endLeftovers(made!.connection, server)
      // 여는 동안 크기가 바뀌었다
      else if (terminal.size !== size) opened.channel.setWindow(terminal.size.rows, terminal.size.cols, 0, 0)
      return { ok: true, mode: made!.mode }
    },

    /** 셸이 없거나 너무 많이 밀려 있으면 false */
    write(owner: number, id: string, text: string): boolean {
      const terminal = mine(owner, id)
      // 기다리는 동안 사용자가 직접 쳤으면 넣지 않는다. xterm이 저절로 보내는 답은 친 것이 아니다
      if (terminal?.pending && !TERMINAL_REPLY.test(text)) dropPending(terminal)
      return (terminal?.tmux ? terminal.tmux.write(text) : terminal?.input?.write(text)) ?? false
    },

    resize(owner: number, id: string, cols: number, rows: number): void {
      const terminal = mine(owner, id)
      if (!terminal) return
      terminal.size = { cols, rows }
      if (terminal.tmux) terminal.tmux.resize(cols, rows)
      else terminal.channel?.setWindow(rows, cols, 0, 0)
    },

    ack(owner: number, id: string, bytes: number): void {
      const terminal = mine(owner, id)
      terminal?.output?.ack(bytes)
      terminal?.tmux?.drawn()
    },

    /** [화면 지우기]. 일반 셸은 서버에 남긴 것이 없다 */
    clear(owner: number, id: string): void {
      mine(owner, id)?.tmux?.clearHistory()
    },

    /**
     * 설치 명령을 그 셸에 입력한다. 화면은 탭 번호만 주고 명령은 여기서 정해 둔 것이다.
     * Enter는 누르지 않는다 (installKeys)
     */
    install(owner: number, id: string): boolean {
      const terminal = mine(owner, id)
      const server = terminal && data.servers.get(terminal.serverId)
      if (!terminal || !server || !installable(terminal) || !terminal.install?.ok) return false
      const { command } = terminal.install
      dropPending(terminal)
      if (!terminal.input!.write(installKeys(command))) return false
      // 입력한 것까지만 안다. sudo 비밀번호는 셸에 바로 치므로 여기를 지나도 적지 않는다
      stepOptions.log.record({ server: logTarget(server), requester: 'user', risk: 'change', label: 'tmux 설치 명령 입력', command, result: 'ok', ms: 0 })
      // [다시 설치]면 처음부터 다시 지켜본다
      terminal.watching?.end()
      watchInstall(terminal)
      return true
    },

    /** 사용자가 탭을 닫음(×). tmux 세션도 끝낸다 */
    close(owner: number, id: string): void {
      const terminal = mine(owner, id)
      if (terminal) destroy(terminal, { record: true })
    },

    /** ×한 탭의 채널이 없다(되살린 뒤 연결하지 않았다). 적어 둔 것을 지우고 세션을 끝낸다 */
    async forget(serverId: string, tab: number): Promise<void> {
      const saved = data.terminal.tabs(serverId).find((t) => t.no === tab)
      if (!saved) return
      const { session } = saved
      // 끝내지 못해도 다음에 끝내게 먼저 적는다
      const pending = session && !live(session) ? data.terminal.addPendingEnd(serverId, session) : undefined
      void data.terminal.dropTab(serverId, tab)
      if (!pending) return
      const connection = links.connection(serverId) ?? queryConnection?.(serverId)
      const server = data.servers.get(serverId)
      if (connection && server) await endOver(connection, server, [session!], 'user')
    },

    /**
     * 서버를 목록에서 지우기 직전. 그 서버의 세션을 확인 창의 말대로 끝낸다. 연결하지 않은 탭, 끊긴 탭, 전에 끝내지 못한 것도.
     * 끝난 것을 확인하지 못한 것이 있으면 true. 지운 뒤에는 다시 해 볼 길이 없어서 화면이 알린다
     */
    async endSaved(serverId: string): Promise<boolean> {
      const server = data.servers.get(serverId)
      if (!server) return false
      const mine = [...terminals.values()].filter((t) => t.serverId === serverId && t.session)
      // 붙어 있는 것은 그 채널로 끝낸다. 탭이 많아 채널을 더 못 열 때도 된다
      const attached = mine.filter((t) => t.tmux && !t.tmux.closed)
      const used = new Set(attached.map((t) => t.session!))
      const saved = [...data.terminal.tabs(serverId).map((tab) => tab.session), ...mine.map((t) => t.session), ...data.terminal.pendingEnds(serverId)]
      const others = [...new Set(saved.filter((session): session is string => Boolean(session) && !used.has(session!)))]
      const all = [...used, ...others]
      if (!all.length) return false

      const confirmed = new Set<string>()
      const connection = queryConnection?.(serverId) ?? links.connection(serverId)
      // 마지막 탭을 닫으면 터미널 연결도 닫히므로 먼저 보낸다
      const work: Promise<unknown>[] = connection && others.length ? [endOver(connection, server, others.slice(0, tmuxEndBatch), 'user').then((ended) => ended.forEach((session) => confirmed.add(session)))] : []
      for (const terminal of attached) {
        const session = terminal.session!
        send(terminal.owner, { id: terminal.id, type: 'end', reason: 'removed', at: Date.now() })
        work.push(destroy(terminal, { record: false })!.then((ended) => ended && confirmed.add(session)))
      }
      // 소리 없이 죽은 연결이면 답이 오지 않는다. [목록에서 삭제]가 명령의 제한만큼 멈춰 보이지 않게 잠깐만 기다린다
      const waited = new AbortController()
      await Promise.race([Promise.allSettled(work), sleep(removeEndWaitMs, undefined, { signal: waited.signal }).catch(() => {})])
      waited.abort()
      return all.some((session) => !confirmed.has(session))
    },

    /** 그 화면이 새로 고쳐지거나 없어졌다 */
    closeOwner(owner: number): void {
      for (const terminal of [...terminals.values()]) if (terminal.owner === owner) destroy(terminal)
    },

    /** 서버 목록이 바뀐 뒤. 지운 서버의 터미널은 끝낸다. 편집한 서버의 셸은 그대로 두고, 믿는 지문이 바뀐 것만 끊는다 */
    serversChanged(): void {
      for (const server of data.servers.list()) links.distrust(server)
      for (const terminal of [...terminals.values()]) {
        if (data.servers.get(terminal.serverId)) continue
        send(terminal.owner, { id: terminal.id, type: 'end', reason: 'removed', at: Date.now() })
        // 지운 서버의 것은 적어 두지 않는다
        destroy(terminal, { record: false })
      }
      void data.terminal.keepServers(data.servers.list().map((server) => server.id))
    },

    /** 깨어나거나 네트워크가 바뀐 뒤 */
    probe: (timeoutMs = wakeProbeMs): void => links.probe(timeoutMs),

    closeAll(): void {
      for (const terminal of [...terminals.values()]) destroy(terminal)
    },

    count: (): number => terminals.size,
    links: (serverId: string): number => links.count(serverId)
  }
}

export type Terminals = ReturnType<typeof createTerminals>

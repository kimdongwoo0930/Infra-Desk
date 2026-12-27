// 열린 터미널들. 번호는 여기서 만들고, 만든 창만 그 번호를 다룬다. Electron을 가져오지 않는다.
// create로 번호를 받고(화면이 듣기 시작) start로 연결한다. 연결하는 동안에도 close할 수 있다
import { randomUUID } from 'node:crypto'
import type { ClientChannel } from 'ssh2'
import type { HostKey, Server } from '../../../shared/models/server'
import type { ServerStatus } from '../../../shared/models/status'
import type { TerminalEvent, TerminalInfo, TerminalStart } from '../../../shared/models/terminal'
import { openShell, recordShell } from '../../commands/terminal/shell'
import { isMacOs } from '../../commands/server/mac/facts'
import { macLocale, terminalEndSettleMs, terminalsMax } from '../../config/terminal'
import { wakeProbeMs } from '../../config/ssh'
import type { DataService } from '../../store/dataService'
import type { CheckStepOptions } from '../check/steps'
import { userAsking, type SignLine } from '../connection/signLine'
import { autoConnect } from '../pool/autoConnect'
import { createInput, createOutput, type OutputLimits } from './flow'
import { createLinks, type Connected, type Link } from './links'
import type { VerifiedConnection } from '../connection/client'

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
}

export function createTerminals({ data, stepOptions, signLine, hostKeyPassed, send, output, settleMs = terminalEndSettleMs, max = terminalsMax, held, looked }: TerminalsOptions) {
  const terminals = new Map<string, Terminal>()
  /** 서버 정보를 읽어 macOS라고 안 연결. 셸의 로캘을 여기에만 보낸다 */
  const macs = new WeakSet<VerifiedConnection>()
  const holds = (owner: number): boolean => [...terminals.values()].some((t) => t.owner === owner)

  /** 연결 확인과 같은 단계(지문 확인 → 로그인). 사용자가 누른 것이라 agent 서명 횟수에 세지 않는다 */
  async function connect(server: Server, signal: AbortSignal): Promise<Connected> {
    let mac = false
    let connection: Extract<Connected, { ok: true }>['connection'] | undefined
    const attempt = autoConnect({
      server,
      data,
      stepOptions,
      asking: userAsking(signLine),
      hostKeyPassed: (hostKey) => hostKeyPassed(server.id, hostKey, server),
      handOver: (passed, info) => {
        if (signal.aborted) return false
        connection = passed
        mac = info !== undefined && isMacOs(info.os)
        return true
      }
    })
    signal.addEventListener('abort', attempt.cancel, { once: true })
    const status = await attempt.done.catch(() => undefined)
    signal.removeEventListener('abort', attempt.cancel)
    if (connection && mac) macs.add(connection)
    // 그만둔 것은 알게 된 것이 없다
    if (!signal.aborted && (connection || status)) looked?.(server.id, connection ? undefined : status)
    return connection ? { ok: true, connection } : { ok: false, status }
  }

  const links = createLinks({
    connect,
    lost(link) {
      for (const terminal of terminals.values()) if (terminal.link === link) finish(terminal, 'lost')
    }
  })

  /** 셸이 끝났다. 터미널(탭)은 닫을 때까지 남는다 */
  function finish(terminal: Terminal, reason: 'exit' | 'lost'): void {
    const { channel, output, id, owner, exitCode } = terminal
    if (!channel) return
    clearTimeout(terminal.settling)
    terminal.channel = terminal.input = terminal.link = undefined
    output?.end()
    terminal.output = undefined
    channel.close()
    send(owner, { id, type: 'end', reason, at: Date.now(), ...(reason === 'exit' && exitCode !== undefined && { code: exitCode }) })
  }

  function wire(terminal: Terminal, channel: ClientChannel, link: Link): void {
    terminal.channel = channel
    terminal.link = link
    const flow = createOutput(
      channel,
      (bytes) => send(terminal.owner, { id: terminal.id, type: 'data', data: bytes }),
      () => {
        // 쌓인 것은 화면에 보내지 않고 버린다
        flow.stop()
        finish(terminal, 'lost')
      },
      output
    )
    terminal.output = flow
    terminal.input = createInput(channel)
    channel.on('error', () => {})
    channel.stderr.on('error', () => {})
    channel.on('exit', (code: number | null) => (terminal.exitCode = code ?? undefined))
    // 연결이 끊겨도 채널은 닫힌다. 잠깐 뒤에 연결이 살아 있는지 보고 가른다
    channel.once('close', () => {
      if (terminal.channel !== channel) return
      terminal.settling = setTimeout(() => finish(terminal, link.dead ? 'lost' : 'exit'), settleMs)
    })
  }

  function mine(owner: number, id: string): Terminal | undefined {
    const terminal = terminals.get(id)
    return terminal?.owner === owner ? terminal : undefined
  }

  function destroy(terminal: Terminal): void {
    terminals.delete(terminal.id)
    if (!holds(terminal.owner)) held?.(terminal.owner, false)
    clearTimeout(terminal.settling)
    terminal.output?.stop()
    terminal.channel?.close()
    terminal.channel = terminal.input = terminal.output = terminal.link = undefined
    links.leave(terminal.serverId)
  }

  return {
    create(owner: number, serverId: string, cols: number, rows: number): TerminalInfo | undefined {
      const server = data.servers.get(serverId)
      if (!server || terminals.size >= max) return undefined
      const id = randomUUID()
      terminals.set(id, { id, owner, serverId, size: { cols, rows }, started: false })
      links.enter(serverId)
      held?.(owner, true)
      return { id, user: server.user, host: server.host }
    },

    /** 한 번만 */
    async start(owner: number, id: string): Promise<TerminalStart> {
      const terminal = mine(owner, id)
      const server = terminal && data.servers.get(terminal.serverId)
      if (!terminal || !server || terminal.started) return { ok: false, reason: 'unknown' }
      terminal.started = true
      const began = performance.now()
      const target = { id: server.id, name: server.name }
      let size = terminal.size
      const opened = await links.open(server, (connection) => {
        size = terminal.size
        return openShell({ connection, server: target, log: stepOptions.log }, size, macs.has(connection) ? { LC_CTYPE: macLocale } : undefined)
      })
      if (!opened.ok) {
        if (opened.reason !== 'refused') recordShell(target, stepOptions.log, opened.reason === 'cancelled' ? 'cancelled' : 'refused', performance.now() - began)
        // 실패한 번호는 버린다. 다시 연결은 새 번호로
        if (terminals.get(id) === terminal) destroy(terminal)
        return opened
      }
      if (terminals.get(id) !== terminal) {
        opened.channel.close()
        return { ok: false, reason: 'cancelled' }
      }
      wire(terminal, opened.channel, opened.link)
      // 여는 동안 크기가 바뀌었다
      if (terminal.size !== size) opened.channel.setWindow(terminal.size.rows, terminal.size.cols, 0, 0)
      return { ok: true }
    },

    /** 셸이 없거나 너무 많이 밀려 있으면 false */
    write: (owner: number, id: string, text: string): boolean => mine(owner, id)?.input?.write(text) ?? false,

    resize(owner: number, id: string, cols: number, rows: number): void {
      const terminal = mine(owner, id)
      if (!terminal) return
      terminal.size = { cols, rows }
      terminal.channel?.setWindow(rows, cols, 0, 0)
    },

    ack(owner: number, id: string, bytes: number): void {
      mine(owner, id)?.output?.ack(bytes)
    },

    close(owner: number, id: string): void {
      const terminal = mine(owner, id)
      if (terminal) destroy(terminal)
    },

    /** 그 화면이 새로 고쳐지거나 없어졌다 */
    closeOwner(owner: number): void {
      for (const terminal of [...terminals.values()]) if (terminal.owner === owner) destroy(terminal)
    },

    /** 서버 목록이 바뀐 뒤. 지운 서버의 터미널은 끝낸다. 편집한 서버의 셸은 그대로 둔다 */
    serversChanged(): void {
      for (const terminal of [...terminals.values()]) {
        if (data.servers.get(terminal.serverId)) continue
        send(terminal.owner, { id: terminal.id, type: 'end', reason: 'removed', at: Date.now() })
        destroy(terminal)
      }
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

// 터미널 시험의 도우미: 127.0.0.1의 셸 서버와, 화면 노릇을 하는 것
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type ssh2 from 'ssh2'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import type { TerminalEvent, TerminalMode } from '../../src/shared/models/terminal'
import { createTerminals, type TerminalsOptions } from '../../src/main/ssh/terminal/terminals'
import { server, setup, until, type SetupOptions } from './pool'
import { PASSWORD, type Policy } from './ssh-auth'
import type { KeyFile } from './ssh-practice'
import { tempDir } from './temp'

export interface ShellSeen {
  channel: ssh2.ServerChannel
  pty: ssh2.PseudoTtyInfo
  sizes: string[]
  env: string[]
}

export interface ShellPolicy {
  /** 주면 exec 채널을 이것이 받는다 */
  exec?: (command: string, channel: ssh2.ServerChannel) => void
  /** true면 그 exec에는 답하지 않는다. 명령을 돌리는 것은 여기서 한다(받았다는 답을 잃은 것) */
  swallow?: (command: string) => boolean
  /** 연결 하나에서 동시에 받는 셸 */
  perConnection?: number
  /** 셸이 열렸을 때. 없으면 받은 것을 그대로 돌려주고 'exit'에 끝낸다 */
  run?: (shell: ShellSeen) => void
  /** 셸 열기를 늦춘다(ms) */
  delayMs?: number
}

const echo = ({ channel }: ShellSeen): void => {
  channel.on('data', (data: Buffer) => {
    if (data.toString() === 'exit\r') {
      channel.exit(3)
      channel.end()
    } else channel.write(data)
  })
}

/**
 * 채널에서 오는 것을 자식의 표준 입력에 잇는다. 자식이 먼저 끝나면 이은 것이 풀려 채널을 아무도 읽지 않는다.
 * 읽지 않는 채널은 'close'가 나지 않아 열린 수가 줄지 않으므로(ssh2는 'end' 뒤에 낸다), 끝까지 읽어 버린다
 */
export function feed(channel: ssh2.ServerChannel, child: ReturnType<typeof spawn>): void {
  channel.pipe(child.stdin!)
  child.stdin!.on('error', () => {})
  child.once('exit', () => {
    channel.unpipe(child.stdin!)
    channel.resume()
  })
}

export async function shellServer(t: TestContext, { perConnection = 10, run = echo, delayMs = 0, exec, swallow }: ShellPolicy = {}, policy: Policy = {}, hostKey?: KeyFile) {
  const shells: ShellSeen[] = []
  const open = new Map<ssh2.Connection, number>()
  const ssh = await server(t, {
    ...policy,
    // 기본 exec(지어낸 서버 정보)는 쓰지 않는다
    ...(exec && { exec: undefined }),
    session: (accept, reject, connection) => {
      if ((open.get(connection) ?? 0) >= perConnection) return reject()
      const session = accept()
      // exec 채널도 셸과 같은 한도를 쓴다
      if (exec) {
        session.on('exec', (ok, _no, info) => {
          if (swallow?.(info.command)) return
          open.set(connection, (open.get(connection) ?? 0) + 1)
          const channel = ok()
          channel.on('close', () => open.set(connection, open.get(connection)! - 1)).on('error', () => {})
          exec(info.command, channel)
        })
      }
      let pty: ssh2.PseudoTtyInfo | undefined
      const seen: { sizes: string[]; env: string[] } = { sizes: [], env: [] }
      session.on('pty', (ok, _no, info) => ((pty = info), ok?.()))
      session.on('env', (ok, _no, info) => (seen.env.push(info.key), ok?.()))
      session.on('window-change', (ok, _no, info) => (seen.sizes.push(`${info.cols}x${info.rows}`), ok?.()))
      session.on('shell', (ok) => {
        open.set(connection, (open.get(connection) ?? 0) + 1)
        setTimeout(() => {
          const channel = ok()
          channel.on('close', () => open.set(connection, open.get(connection)! - 1)).on('error', () => {})
          const shell = { channel, pty: pty!, ...seen }
          shells.push(shell)
          run(shell)
        }, delayMs)
      })
    }
  }, hostKey)
  return { ...ssh, shells, /** 시험 서버가 열렸다고 세는 채널 수 */ counted: (): number => [...open.values()].reduce((sum, count) => sum + count, 0) }
}

/** 임시 HOME의 진짜 bash(shell을 주면 그것, bash나 zsh)를 PTY에 띄운다. 시작 파일은 읽지 않는다(pty-bridge.py). 맥과 리눅스만 */
export function realShell(lang = 'en_US.UTF-8', iutf8 = true, path?: string, shell?: string) {
  const home = tempDir()
  const bridge = fileURLToPath(new URL('./pty-bridge.py', import.meta.url))
  return ({ channel, pty, sizes }: ShellSeen): void => {
    const child = spawn('python3', ['-I', bridge, String(pty.cols), String(pty.rows), home, lang, iutf8 ? '1' : '0', ...(path || shell ? [shell ?? '/bin/bash', ...(path ? [path] : [])] : [])], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] })
    feed(channel, child)
    child.stdout!.pipe(channel, { end: false })
    const control = child.stdio[3] as NodeJS.WritableStream
    control.on('error', () => {})
    const watch = setInterval(() => {
      const size = sizes.shift()
      if (size) control.write(`${size.replace('x', ' ')}\n`)
    }, 10)
    child.on('exit', (code) => {
      clearInterval(watch)
      channel.exit(code ?? 1)
      channel.end()
    })
    channel.on('close', () => child.kill())
  }
}

export const OWNER = 7

export interface ScreenOptions extends SetupOptions, Partial<Pick<TerminalsOptions, 'output' | 'settleMs' | 'max' | 'tmux' | 'tmuxEndMs' | 'tmuxLimits' | 'install' | 'connection' | 'typing' | 'boxes'>> {
  held?: TerminalsOptions['held']
  looked?: TerminalsOptions['looked']
  /** false면 다 그렸다고 알리지 않는다 */
  ack?: boolean
}

/** 저장소, 터미널들, 그리고 받은 것을 쌓는 화면 */
export function screen(t: TestContext, ports: number[], options: ScreenOptions = {}) {
  const base = setup(t, ports, options)
  const received = new Map<string, Buffer[]>()
  const ends = new Map<string, Extract<TerminalEvent, { type: 'end' }>>()
  const state = { ack: options.ack ?? true }
  const refills: string[] = []
  const installs: { id: string; result: string }[] = []
  /** 명령을 넣지 못했다고 알린 터미널 */
  const untyped: string[] = []
  /** 그 알림에 실려 온 복사할 명령. 없으면 undefined */
  const copyable: (string | undefined)[] = []
  /** before: 그때까지 받은 글 조각 수 */
  const modes: { id: string; mode: TerminalMode; before: number }[] = []
  const terminals = createTerminals({
    data: base.data,
    stepOptions: { log: { record: (entry) => void base.recorded.push(entry) }, os: 'mac', home: () => base.home, agentSocket: options.agentSocket ?? (() => undefined), keepalive: options.keepalive },
    signLine: createSignLine(),
    hostKeyPassed: () => {},
    output: options.output,
    settleMs: options.settleMs ?? 50,
    max: options.max,
    held: options.held,
    looked: options.looked,
    tmux: options.tmux,
    tmuxEndMs: options.tmuxEndMs,
    tmuxLimits: options.tmuxLimits,
    install: options.install,
    typing: options.typing,
    connection: options.connection,
    boxes: options.boxes,
    send: (owner, event) => {
      if (event.type === 'end') return void ends.set(event.id, event)
      if (event.type === 'refill') return void refills.push(event.id)
      if (event.type === 'untyped') return void (untyped.push(event.id), copyable.push(event.command))
      if (event.type === 'mode') return void modes.push({ id: event.id, mode: event.mode, before: received.get(event.id)?.length ?? 0 })
      if (event.type === 'install') return void installs.push({ id: event.id, result: event.result })
      received.set(event.id, [...(received.get(event.id) ?? []), Buffer.from(event.data)])
      if (state.ack) setImmediate(() => terminals.ack(owner, event.id, event.data.length))
    }
  })
  t.after(() => terminals.closeAll())

  const add = (port: number) => base.save(base.draft(port, { password: PASSWORD }, { kind: 'password', saved: true }))
  const text = (id: string): string => Buffer.concat(received.get(id) ?? []).toString('utf8')
  const bytes = (id: string): number => (received.get(id) ?? []).reduce((sum, chunk) => sum + chunk.length, 0)
  /** 번호를 받고 연결까지 */
  async function open(serverId: string, cols = 80, rows = 24): Promise<string> {
    const info = terminals.create(OWNER, serverId, cols, rows)
    assert.ok(info)
    const started = await terminals.start(OWNER, info.id)
    assert.ok(started.ok, JSON.stringify(started))
    return info.id
  }
  const shows = (id: string, wanted: string, ms = 5000) => until(() => text(id).includes(wanted), `화면의 ${JSON.stringify(wanted)}, 지금 ${JSON.stringify(text(id).slice(-300))}`, ms)
  const ended = (id: string) => until(() => ends.has(id), '끝남 알림')
  return { ...base, terminals, received, ends, refills, modes, installs, untyped, copyable, state, add, open, text, bytes, shows, ended }
}

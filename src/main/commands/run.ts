// 서버로 명령을 보내는 곳은 여기 하나다. 로그인한 연결의 channel()을 부르는 곳도 여기뿐이다.
// 보낸 명령은 모두 기록한다. 어느 서버인지와 기록할 곳을 주지 않으면 부를 수 없다
import type { ClientChannel } from 'ssh2'
import type { VerifiedConnection } from '../ssh/connection/client'
import { isTimeout } from '../ssh/connection/abort'
import type { LogTarget, Recorder } from '../log/record'
import { commandOutputMaxBytes, commandTimeoutMs } from '../config/ssh'

/** 누가 시켰는지 */
export type Requester = 'user' | 'app'
/** 읽기 / 변경 / 위험 */
export type Risk = 'read' | 'change' | 'danger'

/** text는 코드에 적힌 글이어야 한다. 사용자나 서버가 준 값을 끼워 넣지 않는다 */
export interface Command {
  /** 기록에 남는 짧은 이름 */
  label: string
  text: string
  requester: Requester
  risk: Risk
}

export type CommandResult =
  | { ok: true; stdout: string; exit: number | null }
  /** refused: 서버가 채널이나 실행을 받지 않음 */
  | { ok: false; code: 'refused' | 'too-big' | 'timeout' | 'cancelled' }

export interface CommandLimits {
  signal: AbortSignal
  timeoutMs?: number
  /** 표준 출력과 오류를 합친 크기 */
  maxBytes?: number
}

/** 명령을 보낼 곳과 그것을 적을 곳 */
export interface Target {
  connection: Pick<VerifiedConnection, 'channel'>
  server: LogTarget
  log: Recorder
}

export function runCommand(
  { connection, server, log }: Target,
  { text, label, requester, risk }: Command,
  { signal, timeoutMs = commandTimeoutMs, maxBytes = commandOutputMaxBytes }: CommandLimits
): Promise<CommandResult> {
  const began = performance.now()
  return new Promise((resolve) => {
    let channel: ClientChannel | undefined
    let done = false
    let size = 0
    let exit: number | null = null
    const out: Buffer[] = []

    const finish = (result: CommandResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      try {
        channel?.close()
      } catch {
        // 이미 끊긴 연결
      }
      // 출력은 적지 않는다
      log.record({
        server,
        requester,
        risk,
        label,
        command: text,
        result: result.ok ? 'ok' : result.code,
        ...(result.ok && { exit: result.exit }),
        ms: Math.round(performance.now() - began)
      })
      resolve(result)
    }
    const onAbort = (): void => finish({ ok: false, code: isTimeout(signal) ? 'timeout' : 'cancelled' })
    const timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), timeoutMs)
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })

    const count = (data: Buffer): boolean => {
      size += data.length
      if (size <= maxBytes) return true
      finish({ ok: false, code: 'too-big' })
      return false
    }

    connection.channel(text).then(
      (opened) => {
        channel = opened
        // 기다리다 그만둔 뒤에 열렸으면 바로 닫는다
        if (done) return void opened.close()
        opened
          .on('data', (data: Buffer) => count(data) && out.push(data))
          .on('exit', (code: number | null) => (exit = code))
          .on('error', () => {})
          // 답이 빠르면 'exit'는 여기 붙기 전에 지나간다. ssh2는 'close'에도 종료 코드를 준다
          .on('close', (code?: number | null) => finish({ ok: true, stdout: Buffer.concat(out).toString('utf8'), exit: code ?? exit }))
        // 읽어야 창이 막히지 않는다
        opened.stderr.on('data', count).on('error', () => {})
        // 입력을 기다리는 강제 명령이 있다
        opened.end()
      },
      () => finish({ ok: false, code: 'refused' })
    )
  })
}

/**
 * 열어 두고 쓰는 명령(tmux 제어 모드)의 채널을 연다. 채널로 오가는 글은 기록하지 않는다.
 * 서버가 받지 않거나 시간 안에 답이 없으면 undefined
 */
export function openCommandChannel(
  { connection, server, log }: Target,
  { text, label, requester, risk }: Command,
  timeoutMs: number
): Promise<ClientChannel | undefined> {
  const began = performance.now()
  return new Promise((resolve) => {
    let done = false
    const finish = (channel: ClientChannel | undefined, result: 'ok' | 'refused' | 'timeout'): void => {
      if (done) return void channel?.close()
      done = true
      clearTimeout(timer)
      log.record({ server, requester, risk, label, command: text, result, ms: Math.round(performance.now() - began) })
      resolve(channel)
    }
    const timer = setTimeout(() => finish(undefined, 'timeout'), timeoutMs)
    connection.channel(text).then(
      (channel) => finish(channel, 'ok'),
      () => finish(undefined, 'refused')
    )
  })
}

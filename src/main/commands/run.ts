// 서버로 명령을 보내는 곳은 여기 하나다. 로그인한 연결의 channel()을 부르는 곳도 여기뿐이다.
// 보낸 명령은 모두 기록한다. 어느 서버인지와 기록할 곳을 주지 않으면 부를 수 없다
import type { ClientChannel } from 'ssh2'
import { CHANNEL_LOST, type VerifiedConnection } from '../ssh/connection/client'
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

/** 경로처럼 사용자가 정한 값이 드는 명령. 값은 quote.ts의 shQuoted로만 넣는다. 파일의 내용이나 비밀값은 넣지 않는다 */
export interface Script {
  label: string
  /** /bin/sh가 읽을 글. 기록에는 이것이 남는다 */
  script: string
  /** 기록에 남기지 않을 값이 있으면 그것을 가린 글. 있으면 script 대신 남는다 */
  logged?: string
  requester: Requester
  risk: Risk
  /** 표준 입력을 열어 두고 보낸다. 글은 그것이 닫히면 스스로 멈춘다(commands/files/common/stoppable.ts) */
  stoppable?: true
}

export type CommandResult =
  | { ok: true; stdout: string; exit: number | null }
  /** refused: 서버가 채널이나 실행을 받지 않음. noChannel은 그중 채널을 더 열어 주지 않은 것(실행을 받지 않는 계정과 다르다) */
  | { ok: false; code: 'refused' | 'lost' | 'too-big' | 'timeout' | 'cancelled'; noChannel?: true }

export interface CommandLimits {
  signal: AbortSignal
  timeoutMs?: number
  /** 표준 출력과 오류를 합친 크기 */
  maxBytes?: number
  /** 표준 입력으로 보내고 닫는다. 비밀값일 수 있어 기록하지 않는다. 글은 stdinScriptLine으로 간다 */
  input?: Buffer
}

/** 명령을 보낼 곳과 그것을 적을 곳 */
export interface Target {
  connection: Pick<VerifiedConnection, 'channel'>
  server: LogTarget
  log: Recorder
}

const octal = (text: string): string => [...Buffer.from(text, 'utf8')].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('')

/**
 * 값이 드는 명령은 이 입구로만 보낸다. 로그인 셸(csh, tcsh, fish)은 작은따옴표 안의 줄바꿈 같은 것을 다르게 읽어서
 * 이름 속의 글이 명령으로 돌 수 있다. 글 전체를 8진수로 바꿔 보내면 로그인 셸은 숫자와 \만 본다.
 * /bin/sh는 C 로케일로 띄운다. EUC-KR의 bash 3.2는 이름의 마지막 바이트와 닫는 따옴표를 한 글자로 읽는다
 */
export const scriptLine = (script: string): string => `printf '${octal(script)}' | env LC_ALL=C /bin/sh`

/**
 * scriptLine과 같지만 /bin/sh의 표준 입력이 채널로 남는다(sudo의 비밀번호, sftp-server).
 * 글은 명령 치환으로 받아 돈다. 로그인 셸은 여기서도 숫자와 \만 본다
 */
export const stdinScriptLine = (script: string): string => `env LC_ALL=C /bin/sh -c 'eval "$(printf "${octal(script)}")"'`

export const runScript = (target: Target, { script, logged, stoppable, ...rest }: Script, limits: CommandLimits): Promise<CommandResult> =>
  send(target, { ...rest, text: stoppable || limits.input ? stdinScriptLine(script) : scriptLine(script) }, logged ?? script, limits, stoppable)

export const runCommand = (target: Target, command: Command, limits: CommandLimits): Promise<CommandResult> => send(target, command, command.text, limits)

function send(
  { connection, server, log }: Target,
  { text, label, requester, risk }: Command,
  written: string,
  { signal, timeoutMs = commandTimeoutMs, maxBytes = commandOutputMaxBytes, input }: CommandLimits,
  keepStdin = false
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
      // 닫히지 않는 채널이 귀를 통해 붙들고 있을 수 있다
      out.length = 0
      try {
        // 그만둘 때 서버의 글이 알게
        if (keepStdin) channel?.end()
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
        command: written,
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
          .on('data', (data: Buffer) => !done && count(data) && out.push(data))
          .on('exit', (code: number | null) => (exit = code))
          .on('error', () => {})
          // 답이 빠르면 'exit'는 여기 붙기 전에 지나간다. ssh2는 'close'에도 종료 코드를 준다
          .on('close', (code?: number | null) => finish({ ok: true, stdout: Buffer.concat(out).toString('utf8'), exit: code ?? exit }))
        // 읽어야 창이 막히지 않는다
        opened.stderr.on('data', count).on('error', () => {})
        // 입력을 기다리는 강제 명령이 있다
        if (!keepStdin) opened.end(input)
      },
      // 'refused'는 서버가 거절했거나 보내지 않은 것이라 돌지 않은 것이 확실하다. ssh2는 채널이 거절되면 'Channel open failure', 실행이 거절되면 'Unable to exec'.
      // 'lost'는 답을 못 받고 끊긴 것이라 돌았는지 모른다
      (error: unknown) => {
        const message = error instanceof Error ? error.message : ''
        if (message === CHANNEL_LOST) return finish({ ok: false, code: 'lost' })
        finish({ ok: false, code: 'refused', ...(message.includes('Channel open failure') && { noChannel: true as const }) })
      }
    )
  })
}

/** 열지 못한 까닭. 'refused'만 서버에서 돌지 않은 것이 확실하다 */
export type OpenFailure = 'refused' | 'lost' | 'timeout'

/** 열어 두고 쓰는 명령(tmux 제어 모드)의 채널을 연다. 채널로 오가는 글은 기록하지 않는다 */
export function openCommandChannel(
  { connection, server, log }: Target,
  { text, label, requester, risk }: Command,
  timeoutMs: number,
  written = text
): Promise<ClientChannel | OpenFailure> {
  const began = performance.now()
  return new Promise((resolve) => {
    let done = false
    const finish = (opened: ClientChannel | OpenFailure): void => {
      if (done) return void (typeof opened !== 'string' && opened.close())
      done = true
      clearTimeout(timer)
      log.record({ server, requester, risk, label, command: written, result: typeof opened === 'string' ? opened : 'ok', ms: Math.round(performance.now() - began) })
      resolve(opened)
    }
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    connection.channel(text).then(finish, (error: unknown) => finish(error instanceof Error && error.message === CHANNEL_LOST ? 'lost' : 'refused'))
  })
}

/** 표준 입력을 열어 두는 글(stdinScriptLine)의 채널. 기록에는 script만 남고 채널로 오가는 것(비밀번호, 파일)은 남지 않는다 */
export const openStdinScript = (target: Target, { script, logged, ...rest }: Script, timeoutMs: number): Promise<ClientChannel | OpenFailure> =>
  openCommandChannel(target, { ...rest, text: stdinScriptLine(script) }, timeoutMs, logged ?? script)

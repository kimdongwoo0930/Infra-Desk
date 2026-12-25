// 서버로 명령을 보내는 곳은 여기 하나다. 로그인한 연결의 channel()을 부르는 곳도 여기뿐이다.
// 명령 기록과 접속 풀은 나중에 이 함수에 붙인다
import type { ClientChannel } from 'ssh2'
import type { VerifiedConnection } from '../ssh/connection/client'
import { isTimeout } from '../ssh/connection/abort'
import { commandOutputMaxBytes, commandTimeoutMs } from '../config/ssh'

/** 누가 시켰는지 */
export type Requester = 'user' | 'app'
/** 읽기 / 변경 / 위험 */
export type Risk = 'read' | 'change' | 'danger'

/** text는 코드에 적힌 글이어야 한다. 사용자나 서버가 준 값을 끼워 넣지 않는다 */
export interface Command {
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

export function runCommand(
  connection: Pick<VerifiedConnection, 'channel'>,
  { text }: Command,
  { signal, timeoutMs = commandTimeoutMs, maxBytes = commandOutputMaxBytes }: CommandLimits
): Promise<CommandResult> {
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
          .on('close', () => finish({ ok: true, stdout: Buffer.concat(out).toString('utf8'), exit }))
        // 읽어야 창이 막히지 않는다
        opened.stderr.on('data', count)
        // 입력을 기다리는 강제 명령이 있다
        opened.end()
      },
      () => finish({ ok: false, code: 'refused' })
    )
  })
}

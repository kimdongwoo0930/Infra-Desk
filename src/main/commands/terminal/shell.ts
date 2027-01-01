// 셸을 여는 곳은 여기 하나다. 로그인한 연결의 shell()을 부르는 곳도 여기뿐이다.
// 기록에는 열었다는 것과 결과만 남긴다. 셸에서 오간 글은 남기지 않는다
import type { ClientChannel } from 'ssh2'
import type { LogTarget, Recorder } from '../../log/record'
import type { VerifiedConnection } from '../../ssh/connection/client'
import { terminalOpenTimeoutMs } from '../../config/terminal'

export const SHELL_TERM = 'xterm-256color'

export interface ShellTarget {
  connection: Pick<VerifiedConnection, 'shell'>
  server: LogTarget
  log: Recorder
}

/** 터미널을 열려던 결과를 적는다. 연결하지 못해 셸까지 가지 못한 것도 */
export function recordShell(server: LogTarget, log: Recorder, result: 'ok' | 'refused' | 'timeout' | 'cancelled', ms: number, container?: string): void {
  log.record({ server, requester: 'user', risk: 'change', label: container === undefined ? '터미널 열기' : `컨테이너 셸 열기: ${container}`, command: '(셸)', result, ms: Math.round(ms) })
}

/** 서버가 받지 않거나 시간 안에 답이 없으면 undefined */
export function openShell(
  { connection, server, log }: ShellTarget,
  size: { cols: number; rows: number },
  env?: Record<string, string>,
  timeoutMs = terminalOpenTimeoutMs
): Promise<ClientChannel | undefined> {
  const began = performance.now()
  return new Promise((resolve) => {
    let done = false
    const finish = (channel: ClientChannel | undefined, result: 'ok' | 'refused' | 'timeout'): void => {
      if (done) return void channel?.close()
      done = true
      clearTimeout(timer)
      recordShell(server, log, result, performance.now() - began)
      resolve(channel)
    }
    const timer = setTimeout(() => finish(undefined, 'timeout'), timeoutMs)
    connection.shell({ term: SHELL_TERM, ...size }, env).then(
      (channel) => finish(channel, 'ok'),
      () => finish(undefined, 'refused')
    )
  })
}

/** pty가 있는 채널에서 명령 하나를 띄운다(컨테이너 셸). 기록은 부른 쪽이 recordShell로 남긴다 */
export function openExec(connection: Pick<VerifiedConnection, 'terminal'>, line: string, size: { cols: number; rows: number }, timeoutMs = terminalOpenTimeoutMs): Promise<ClientChannel | 'refused' | 'timeout'> {
  return new Promise((resolve) => {
    let done = false
    const finish = (result: ClientChannel | 'refused' | 'timeout'): void => {
      if (done) return void (typeof result !== 'string' && result.close())
      done = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    connection.terminal(line, { term: SHELL_TERM, ...size }).then(finish, () => finish('refused'))
  })
}

// 전송이 서버에서 일하는 손: SFTP와 글 돌리기를 한데. 로그인한 사용자의 것이거나 root의 것이다.
// 방향의 코드는 어느 쪽인지 몰라도 된다. root인지는 root가 있는지로 안다
import type { Server } from '../../../shared/models/server'
import { runScript, type CommandResult, type Script } from '../../commands/run'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import type { Session } from '../files/session'
import { inTurn } from './channels'

export interface Hands {
  session: Session
  run(script: Script, limits: { signal: AbortSignal; timeoutMs?: number }): Promise<CommandResult>
  /** 관리자의 손. uid는 로그인한 사용자 */
  root?: { uid: number }
}

export const userHands = (server: Server, session: Session, connection: VerifiedConnection, log: Recorder): Hands => ({
  session,
  run: (script, limits) => inTurn(connection, limits.signal, () => runScript({ connection, server: { id: server.id, name: server.name }, log }, script, limits))
})

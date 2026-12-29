// 전송이 서버에서 일하는 손: SFTP와 글 돌리기를 한데. 로그인한 사용자의 것이거나 root의 것이다.
// 방향의 코드는 어느 쪽인지 몰라도 된다. root인지는 root가 있는지로 안다
import type { Server } from '../../../shared/models/server'
import { runScript, type CommandResult, type Script } from '../../commands/run'
import { commandTimeoutMs } from '../../config/ssh'
import type { Admin, AdminWork } from '../admin/admin'
import { SudoError } from '../admin/sudo'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import type { Session } from '../files/session'
import { inTurn } from './channels'
import { NeedPassword } from './resume/signals'

export interface Hands {
  session: Session
  run(script: Script, limits: { signal: AbortSignal; timeoutMs?: number }): Promise<CommandResult>
  /** 관리자의 손. uid와 home은 로그인한 사용자의 것 */
  root?: { uid: number; home: string }
}

export const userHands = (server: Server, session: Session, connection: VerifiedConnection, log: Recorder): Hands => ({
  session,
  run: (script, limits) => inTurn(connection, limits.signal, () => runScript({ connection, server: { id: server.id, name: server.name }, log }, script, limits))
})

/** 잠깐 쓰는 root의 손(훑기, 치우기). 붙들지 않는다 */
export const adminHands = (work: AdminWork, uid: number, home: string): Hands => ({
  session: work.session,
  root: { uid, home },
  run: (script, { signal, timeoutMs = commandTimeoutMs }) => work.run(script, { signal, timeoutMs })
})

export type RootHands = Hands & { release(): void }

/**
 * 관리자 통로를 붙든 손. 놓을 때까지 통로가 남는다. 열지 못하면 SudoError.
 * 글은 그때 기억하는 비밀번호로 돌고, 없으면 NeedPassword
 */
export async function rootHands(admin: Admin, server: Server, connection: VerifiedConnection, login: Session): Promise<RootHands> {
  const { uid } = await admin.probe(server, connection)
  if (uid === undefined) throw new SudoError('failed')
  const home = await login.realpath('.')
  if (typeof home !== 'string') throw new SudoError('failed')
  const hold = await admin.hold(server, connection)
  return {
    session: hold.session,
    root: { uid, home },
    release: hold.release,
    run: (script, { signal, timeoutMs = commandTimeoutMs }) =>
      inTurn(connection, signal, () =>
        hold.run(script, { signal, timeoutMs }).catch((error: unknown): CommandResult => {
          if (!(error instanceof SudoError)) throw error
          if (error.kind === 'need-password' || error.kind === 'wrong') throw new NeedPassword()
          return { ok: false, code: 'refused' }
        })
      )
  }
}

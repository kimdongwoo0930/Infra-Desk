// 권한이 없다는 답을 받은 뒤에, 이 계정과 서버에서 관리자 권한을 쓸 수 있는지
import type { Server } from '../../../shared/models/server'
import type { VerifiedConnection } from '../connection/client'
import { attrsOf, FileError } from '../files/list'
import type { Session } from '../files/session'
import type { Admin, Probe } from './admin'

/** 맥은 자기 것이어도 몇 폴더를 원격 로그인에게 주지 않는다. 권한 비트는 있는데 거절되면 그것이다 */
export async function ownedButDenied(session: Session, path: string, uid: number, write: boolean): Promise<boolean> {
  const attrs = attrsOf(await session.stat(path).catch(() => undefined))
  const mode = typeof attrs['mode'] === 'number' ? attrs['mode'] : 0
  const need = (mode & 0o170000) === 0o040000 ? (write ? 0o700 : 0o500) : write ? 0o600 : 0o400
  return attrs['uid'] === uid && (mode & need) === need
}

/** 관리자 권한으로 어떻게 할 수 있는지. 안 되면 까닭을 던진다 */
export async function adminRoute(admin: Admin, server: Server, session: Session, connection: VerifiedConnection, path: string, write = false): Promise<Probe> {
  // 명령을 돌릴 수 없는 계정은 관리자 권한도 없다
  const probe = await admin.probe(server, connection).catch(() => {
    throw new FileError('permission')
  })
  if (probe.uid === 0) throw new FileError('permission')
  if (probe.mac && probe.uid !== undefined && (await ownedButDenied(session, path, probe.uid, write))) throw new FileError('mac-protected')
  if (probe.sudo === 'none') throw new FileError('permission')
  if (!probe.sftpServer) throw new FileError('no-admin')
  return probe
}

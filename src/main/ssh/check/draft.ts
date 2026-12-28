// 저장한 서버에서 확인에 쓰는 값을 만들고, 로그인에 쓰는 것이 같은지 본다. 연결 확인과 자동 연결이 같이 쓴다
import type { ConnectionCheck } from '../../../shared/models/check'
import type { Server, ServerDraft } from '../../../shared/models/server'
import { sameAddress } from '../../../shared/rules/serverRules'

export const draftOf = ({ name, groupId, host, port, user, auth, source }: Server): ConnectionCheck['draft'] => ({
  name,
  groupId,
  host,
  port,
  user,
  auth,
  source
})

type Target = ConnectionCheck['draft'] | ServerDraft | Server

/**
 * 이 연결의 서버를 이제 믿지 않는다: 저장한 지문이 연결이 확인한 것과 다르다(새 지문을 믿었다).
 * 아직 저장한 지문이 없거나 처음 믿은 것이 이 연결의 것이면 거짓이다
 */
export const distrusted = (connection: { fingerprint(): string }, server: Pick<Server, 'hostKey'>): boolean =>
  server.hostKey !== undefined && server.hostKey.fingerprint !== connection.fingerprint()

/** 로그인에 쓰는 것이 같은지. 비밀번호의 저장 여부는 보지 않는다 */
export const sameLogin = (a: Target, b: Target): boolean =>
  sameAddress(a, b) &&
  a.user === b.user &&
  a.auth.kind === b.auth.kind &&
  (a.auth.kind !== 'key' || (b.auth.kind === 'key' && a.auth.keyId === b.auth.keyId)) &&
  (a.auth.kind !== 'key-path' || (b.auth.kind === 'key-path' && a.auth.path === b.auth.path)) &&
  (a.auth.kind !== 'agent' || (b.auth.kind === 'agent' && a.auth.identityAgent === b.auth.identityAgent && a.auth.publicKey === b.auth.publicKey))

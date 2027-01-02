import type { Server } from '../../../shared/models/server'

/** 파일과 관리자 비밀번호를 묶어 두는 곳. 하나라도 바뀌면 같은 서버 번호라도 다른 곳일 수 있다 */
export interface Bound {
  address: string
  /** 처음 연결하며 적기 전일 수 있다 */
  fingerprint?: string
  /** 적어 둔 서버의 임시 파일에만: root가 만든 것. root만 지운다 */
  admin?: true
}
export const boundTo = (server: Server): Bound => ({ address: [server.host, server.port, server.user].join('\0'), fingerprint: server.hostKey?.fingerprint })
/** then의 지문이 아직 없었으면 주소와 사용자만 본다 */
export const sameBound = (then: Bound, now: Bound): boolean => now.address === then.address && (then.fingerprint === undefined || now.fingerprint === then.fingerprint)
/** 글로 적어 둔 것끼리(containers watch의 serverKey). 같은 글이 아니어도 적던 때에 지문이 없었으면 주소와 사용자만 본다 */
export function sameServerKey(then: string | undefined, now: string | undefined): boolean {
  if (then === undefined || now === undefined) return false
  if (then === now) return true
  try {
    return sameBound(JSON.parse(then) as Bound, JSON.parse(now) as Bound)
  } catch {
    return false
  }
}
export const stillBound = (bound: Bound, server: Server): boolean => sameBound(bound, boundTo(server))

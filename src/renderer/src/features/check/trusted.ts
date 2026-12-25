// 이 탭에서 방금 신뢰한 지문. 같은 주소·포트에서 같은 키가 오면 또 묻지 않는다.
// 화면은 지문을 만들어 보내지 않는다. main이 받아 확인에 실은 것과 비교해 [신뢰하고 계속]을 대신 누를 뿐이고,
// main은 자기가 받은 그 키를 확인한 것으로 친다. 저장한 지문이나 known_hosts와 다르면 main이 묻기 전에 막는다
import type { ConnectionCheck } from '../../../../shared/models'
import { sameAddress } from '../../../../shared/rules/serverRules'

export interface Trusted {
  host: string
  port: number
  fingerprint: string
}

/** 사용자가 [신뢰하고 계속]을 누른 확인에서 */
export const trustedIn = ({ draft, hostKey }: ConnectionCheck): Trusted | undefined =>
  hostKey && { host: draft.host, port: draft.port, fingerprint: hostKey.fingerprint }

/** 지문을 묻는 확인인데 방금 신뢰한 것과 완전히 같은지 */
export const trustedBefore = (trusted: Trusted | undefined, { result, draft, hostKey }: ConnectionCheck): boolean =>
  result === 'needs-trust' && trusted !== undefined && hostKey?.fingerprint === trusted.fingerprint && sameAddress(trusted, draft)

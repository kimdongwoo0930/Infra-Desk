// 상태의 이름표. React와 api를 가져오지 않는다 (시험에서 바로 부른다)
import type { BlockReason, ServerStatus } from '../../../shared/models'
import { statusText } from '../../../shared/rules/statusText'

export { statusText }

/** 바뀐 것이 아니라 키를 믿을 수 없어 막은 것 */
const SHUT: BlockReason[] = ['revoked', 'stored-broken']

/** kind는 화면에 보일 상태, status는 main이 말한 상태 */
export const statusLabel = (kind: ServerStatus['kind'], status?: ServerStatus): string =>
  kind === 'key-changed' && status?.kind === 'key-changed' && SHUT.includes(status.reason) ? '지문 막힘' : statusText[kind]

/** 상태 글의 색(홈의 표와 카드). 색은 손봐야 하는 것에만 */
export const STATUS_TONE: Partial<Record<ServerStatus['kind'], string>> = {
  'auth-failed': 'text-warning',
  'trust-needed': 'text-warning',
  'input-needed': 'text-warning',
  'key-changed': 'text-danger'
}

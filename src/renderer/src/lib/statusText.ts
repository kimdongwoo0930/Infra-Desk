// 상태의 이름표. React와 api를 가져오지 않는다 (시험에서 바로 부른다)
import type { BlockReason, ServerStatus } from '../../../shared/models'

export const statusText: Record<ServerStatus['kind'], string> = {
  connected: '연결됨',
  'trust-needed': '지문 확인 필요',
  'input-needed': '입력 필요',
  'key-changed': '지문 바뀜',
  checking: '확인 중',
  unreachable: '응답 없음',
  'auth-failed': '인증 실패',
  'tailscale-off': 'Tailscale 꺼짐',
  unknown: '확인 안 함'
}

/** 바뀐 것이 아니라 키를 믿을 수 없어 막은 것 */
const SHUT: BlockReason[] = ['revoked', 'stored-broken']

/** kind는 화면에 보일 상태, status는 main이 말한 상태 */
export const statusLabel = (kind: ServerStatus['kind'], status?: ServerStatus): string =>
  kind === 'key-changed' && status?.kind === 'key-changed' && SHUT.includes(status.reason) ? '지문 막힘' : statusText[kind]

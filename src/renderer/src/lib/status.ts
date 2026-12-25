import { features } from '../api'
import { shownKind } from './shownKind'
import type { Server, ServerStatus } from '../../../shared/models'

export type StatusKind = ServerStatus['kind']
export { shownKind }

export const statusText: Record<StatusKind, string> = {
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

/** 상단 바에 보이는 순서 */
const ORDER: StatusKind[] = ['connected', 'unreachable', 'key-changed', 'trust-needed', 'input-needed', 'auth-failed', 'tailscale-off', 'checking', 'unknown']

/** 아직 상태를 못 받은 서버는 확인 중 */
export const statusOf = (statuses: Record<string, ServerStatus>, id: string): StatusKind =>
  statuses[id]?.kind ?? 'checking'

/** 0인 것은 뺀다 */
export function countStatuses(
  servers: Server[],
  statuses: Record<string, ServerStatus>,
  online = true
): { kind: StatusKind; count: number }[] {
  return ORDER.map((kind) => ({
    kind,
    count: servers.filter((s) => shownKind(statusOf(statuses, s.id), online) === kind).length
  })).filter((item) => item.count > 0)
}

/** [터미널 열기]가 꺼진 이유. 켤 수 있으면 undefined */
export const terminalOffReason = (status: ServerStatus['kind']): string | undefined =>
  !features.terminal || status === 'unknown' ? '아직 할 수 없어요' : status === 'connected' ? undefined : '연결 후에 열려요'


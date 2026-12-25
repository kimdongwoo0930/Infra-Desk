import { features } from '../api'
import { shownKind } from './shownKind'
import { statusLabel } from './statusText'
import type { Server, ServerStatus } from '../../../shared/models'

export type StatusKind = ServerStatus['kind']
export { shownKind }
export { statusLabel, statusText } from './statusText'

/** 상단 바에 보이는 순서 */
const ORDER: StatusKind[] = ['connected', 'unreachable', 'key-changed', 'trust-needed', 'input-needed', 'auth-failed', 'tailscale-off', 'checking', 'unknown']

/** 아직 상태를 못 받은 서버는 확인 중 */
export const statusOf = (statuses: Record<string, ServerStatus>, id: string): StatusKind =>
  statuses[id]?.kind ?? 'checking'

/** 0인 것은 뺀다. 같은 상태라도 이름표가 다르면 따로 센다 */
export function countStatuses(
  servers: Server[],
  statuses: Record<string, ServerStatus>,
  online = true
): { kind: StatusKind; label: string; count: number }[] {
  return ORDER.flatMap((kind) => {
    const labels = new Map<string, number>()
    for (const { id } of servers) {
      if (shownKind(statusOf(statuses, id), online) !== kind) continue
      const label = statusLabel(kind, statuses[id])
      labels.set(label, (labels.get(label) ?? 0) + 1)
    }
    return [...labels].map(([label, count]) => ({ kind, label, count }))
  })
}

/** [터미널 열기]가 꺼진 이유. 켤 수 있으면 undefined */
export const terminalOffReason = (status: ServerStatus['kind']): string | undefined =>
  !features.terminal || status === 'unknown' ? '아직 할 수 없어요' : status === 'connected' ? undefined : '연결 후에 열려요'


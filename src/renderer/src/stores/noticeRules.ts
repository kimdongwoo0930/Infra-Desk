// 상태가 바뀐 것을 알림으로 띄울지. 묶기와 띄우는 것은 statusWatch.ts가 한다. 화면을 가져오지 않는다
import type { ServerStatus } from '../../../shared/models'

/** 알림의 기준이 되는 상태. 다른 확인 결과는 확인한 화면이 말한다 */
export type Mark = 'connected' | 'unreachable' | 'auth-failed' | 'key-changed'

export interface Seen {
  /** 마지막으로 알린(또는 알리지 않고 넘긴) 상태 */
  noted?: Mark
  /** 이 컴퓨터의 네트워크가 끊겨 "응답 없음"이 된 적이 있고 아직 돌아오지 않음 */
  offline?: boolean
  /** 다시 붙어서 "응답 없음" 알림을 거뒀지만 아직 돌아왔다고 하지 않았다. 또 끊기면 다시 알린다 */
  withdrawn?: boolean
}

/** holds: 앞에 띄운 알림이 아직 맞아서 거두지 않는다 */
export function judge(seen: Seen, status: ServerStatus): { seen: Seen; tell: boolean; holds?: boolean } {
  const { kind } = status
  if (kind !== 'connected' && kind !== 'unreachable' && kind !== 'auth-failed' && kind !== 'key-changed') return { seen, tell: false }
  // 내 네트워크 탓은 띠가 말한다. 거기서 돌아온 것도 알리지 않는다
  if (status.kind === 'unreachable' && status.reason === 'offline') return { seen: { ...seen, offline: true }, tell: false }
  if (seen.offline && kind === 'connected') return { seen: { noted: kind }, tell: false }
  // 거듭 끊기던 서버가 다시 붙으면 앞의 알림은 바로 거두고, 돌아왔다는 말은 오래 붙어 있은 뒤에 한다
  if (status.kind === 'connected' && status.unsteady && seen.noted === 'unreachable') return { seen: { ...seen, withdrawn: true }, tell: false }
  const next: Seen = { noted: kind }
  if (seen.noted === kind) {
    if (kind === 'unreachable' && seen.withdrawn) return { seen: next, tell: true }
    return { seen: next, tell: false, holds: kind === 'unreachable' }
  }
  // 앱을 켠 뒤 첫 결과는 알리지 않는다. 바뀐 지문은 처음이어도 알린다
  return { seen: next, tell: seen.noted !== undefined || kind === 'key-changed' }
}

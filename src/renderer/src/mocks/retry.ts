import { getSettings } from './settings'
import { state } from './store'
import { MINUTE } from './timing'
import { retryStepsMin } from '../../../shared/config/settings'

const FAILURES = { dns: '주소를 찾지 못함', timeout: '포트 연결 시간 초과', refused: '연결 거부', offline: '네트워크 없음', dropped: '연결되자마자 끊김' }

/** 한 번 더 실패한 것으로 적고 다음 확인 시각을 잡는다 */
export function retryLater(id: string, now: number): void {
  const status = state.statuses[id]
  const detail = state.details[id]
  if (status?.kind !== 'unreachable' || !detail) return
  const max = getSettings().servers.retryMaxMin
  const minutes = Math.min(retryStepsMin[detail.failures] ?? max, max)
  detail.failures += 1
  detail.attempts = [
    { at: now, since: now, count: 1, ok: false, text: `${FAILURES[status.reason]} · 다음은 ${minutes}분 뒤` },
    ...detail.attempts
  ].slice(0, 30)
  state.statuses = { ...state.statuses, [id]: { ...status, nextCheckAt: now + minutes * MINUTE } }
}

// 앱을 켠 뒤 서버에 연결해 본 것. 메모리에만 두고 파일에는 적지 않는다
import type { ConnectionAttempt } from '../../../shared/models/overview'
import type { ServerStatus } from '../../../shared/models/status'
import { statusText } from '../../../shared/rules/statusText'
import { attemptsKept } from '../../config/ssh'

export function createAttempts(changed: (id: string) => void, now: () => number = Date.now) {
  const all = new Map<string, ConnectionAttempt[]>()
  return {
    /** status는 연결해 본 결과. 결과가 아닌 것(그만둠, 확인 중)은 적지 않는다 */
    record(id: string, status: ServerStatus | undefined): void {
      if (!status || status.kind === 'checking' || status.kind === 'unknown') return
      const text = ('detail' in status && status.detail) || statusText[status.kind]
      // 화면은 새것부터
      all.set(id, [{ at: now(), ok: status.kind === 'connected', text }, ...(all.get(id) ?? [])].slice(0, attemptsKept))
      changed(id)
    },
    get: (id: string): ConnectionAttempt[] => all.get(id) ?? [],
    forget: (id: string): void => void all.delete(id)
  }
}

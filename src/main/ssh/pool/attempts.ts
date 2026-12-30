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
      const ok = status.kind === 'connected'
      const at = now()
      const [last, ...older] = all.get(id) ?? []
      // 화면은 새것부터. 같은 것이 이어지면 한 줄로 묶어서 끊긴 동안의 재시도가 앞의 기록을 밀어내지 않게
      const same = last && last.ok === ok && last.text === text
      const head = same ? { ...last, at, count: last.count + 1 } : { at, since: at, count: 1, ok, text }
      all.set(id, [head, ...(same || !last ? older : [last, ...older])].slice(0, attemptsKept))
      changed(id)
    },
    get: (id: string): ConnectionAttempt[] => all.get(id) ?? [],
    forget: (id: string): void => void all.delete(id)
  }
}

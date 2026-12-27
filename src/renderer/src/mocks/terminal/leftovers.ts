// 예시 모드의 남은 터미널 알림. 서버를 보지 않고, 연습용 셸에서 친 명령이 만든다
import type { LeftoverBridge } from '../../../../shared/bridge/bridge'
import type { LeftoverNotice } from '../../../../shared/models'
import { hourMs } from '../../../../shared/config/time'

export interface MockLeftovers extends LeftoverBridge {
  add(serverId: string, programs: string[]): void
}

export function mockLeftovers(): MockLeftovers {
  const watchers = new Set<(notices: LeftoverNotice[]) => void>()
  let notices: LeftoverNotice[] = []
  let made = 0
  const publish = (next: LeftoverNotice[]): void => {
    notices = next
    watchers.forEach((cb) => cb(notices))
  }
  return {
    add(serverId, programs) {
      const id = `leftover-${++made}`
      publish([...notices, { id, serverId, keys: programs.map((_, i) => `${id}-${i}`), programs, lastOutputAt: Date.now() - 14 * hourMs }])
    },
    list: async () => notices,
    async end(noticeId) {
      publish(notices.filter((notice) => notice.id !== noticeId))
      return true
    },
    onChanged(cb) {
      watchers.add(cb)
      return () => watchers.delete(cb)
    }
  }
}

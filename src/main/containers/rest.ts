// 시간을 넘긴 서버는 쉬었다 읽는다. 매달린 dockerd에 다시 보내면 서버에 멈춘 docker가 쌓인다(디스크 읽기와 같은 까닭).
// 연결이 바뀌어도 데몬은 그대로라 서버마다 하나를 두고 이어 쓴다
import { containerRestAfterTimeoutMs, containerRestMaxMs } from '../config/containers'

export function createRest(now: () => number = () => performance.now()) {
  let until = 0
  let times = 0
  return {
    resting: (): boolean => now() < until,
    slow(): void {
      // 같이 가던 읽기가 함께 넘긴 것은 한 번으로
      if (now() < until) return
      until = now() + Math.min(containerRestMaxMs, containerRestAfterTimeoutMs * 2 ** times++)
    },
    fine(): void {
      times = 0
    }
  }
}

export type Rest = ReturnType<typeof createRest>

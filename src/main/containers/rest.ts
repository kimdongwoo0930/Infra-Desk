// 시간을 넘긴 서버는 쉬었다 읽는다. 매달린 dockerd에 다시 보내면 서버에 멈춘 docker가 쌓인다(디스크 읽기와 같은 까닭).
// 연결이 바뀌어도 데몬은 그대로라 서버마다 하나를 두고 이어 쓴다
import { containerPipeDropForgetMs, containerRestAfterTimeoutMs, containerRestMaxMs } from '../config/containers'

export function createRest(now: () => number = () => performance.now()) {
  let until = 0
  let times = 0
  // 서버가 관리자 통로를 끊은 것
  let drops = 0
  let droppedAt = -Infinity
  let cutUntil = 0
  return {
    resting: (): boolean => now() < until,
    slow(): void {
      // 같이 가던 읽기가 함께 넘긴 것은 한 번으로
      if (now() < until) return
      until = now() + Math.min(containerRestMaxMs, containerRestAfterTimeoutMs * 2 ** times++)
    },
    fine(): void {
      times = 0
    },
    /** 서버가 통로를 끊었다. 한 번은 바로 다시 열고, 또 끊으면 점점 뜸하게(다시 열 때마다 서버의 sudo 기록에 남는다) */
    dropped(): void {
      if (now() - droppedAt > containerPipeDropForgetMs) drops = 0
      droppedAt = now()
      cutUntil = drops++ === 0 ? 0 : now() + Math.min(containerRestMaxMs, containerRestAfterTimeoutMs * 2 ** (drops - 2))
    },
    /** 통로를 아직 다시 열지 않는다 */
    cut: (): boolean => now() < cutUntil,
    /** 사용자가 [다시 확인]을 눌렀다. 통로는 바로 다시 열어 본다(시간을 넘긴 쉬기는 그대로) */
    retry(): void {
      cutUntil = 0
    }
  }
}

export type Rest = ReturnType<typeof createRest>

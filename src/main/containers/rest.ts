// 시간을 넘긴 서버는 쉬었다 읽는다. 매달린 dockerd에 다시 보내면 서버에 멈춘 docker가 쌓인다(디스크 읽기와 같은 까닭).
// 연결이 바뀌어도 데몬은 그대로라 서버마다 하나를 두고 이어 쓴다
import { minuteMs } from '../../shared/config/time'
import type { ContainersFailure, DockerUnavailable } from '../../shared/models/containers'
import { containerLogRootPerMinute, containerPipeDropForgetMs, containerRestAfterTimeoutMs, containerRestMaxMs, containerRootRetryMaxMs, containerRootRetryMs } from '../config/containers'

export function createRest(now: () => number = () => performance.now()) {
  let until = 0
  let times = 0
  // 서버가 관리자 통로를 끊은 것
  let drops = 0
  let droppedAt = -Infinity
  let cutUntil = 0
  // 관리자 권한으로 알아봤는데 안 된 것
  let fails = 0
  let rootUntil = 0
  let rootProblem: DockerUnavailable | ContainersFailure | undefined
  let heldBack = false
  /** root로 로그를 연 때(앞으로 잡아 둔 것 포함) */
  let opens: number[] = []
  return {
    /** root로 글 하나를 띄우기 전에: 1분에 정한 수를 넘지 않게 기다릴 시간(ms)을 주고 그 차례를 잡는다 */
    rootOpen(): number {
      const at = now()
      opens = opens.filter((then) => then > at - minuteMs)
      const from = opens.at(-containerLogRootPerMinute)
      const when = from === undefined ? at : Math.max(at, from + minuteMs)
      opens.push(when)
      return when - at
    },
    /** 띄우기 전에 그만둔 차례를 돌려준다 */
    rootBack(): void {
      opens.pop()
    },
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
    /** 관리자 권한으로 알아봤는데 안 됐다. 되풀이되면 더 오래 쉰다 */
    rootFailed(problem: DockerUnavailable | ContainersFailure): void {
      rootProblem = problem
      rootUntil = now() + Math.min(containerRootRetryMaxMs, containerRootRetryMs * 2 ** fails++)
    },
    /** 기억한 비밀번호를 보냈는데 끝이 안 좋았다. 저절로 다시 보내지 않는다(휴대폰 승인 알림이 되풀이될 수 있다) */
    passwordFailed(): void {
      heldBack = true
    },
    passwordHeldBack: (): boolean => heldBack,
    rootWorked(): void {
      heldBack = false
      fails = 0
      rootUntil = 0
    },
    /** 아직 다시 알아보지 않을 때의 앞의 결과 */
    rootBlocked: () => (now() < rootUntil ? rootProblem : undefined),
    /** 사용자가 [다시 확인]을 눌렀다. 쉬는 것을 모두 풀고 바로 한 번 해 본다. 또 안 되면 다시 쉬고, 앞보다 짧아지지 않는다 */
    retry(): void {
      heldBack = false
      until = 0
      cutUntil = 0
      rootUntil = 0
    }
  }
}

export type Rest = ReturnType<typeof createRest>

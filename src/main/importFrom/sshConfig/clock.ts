// 설정을 읽는 데 쓰는 시간의 상한. 남이 만든 설정이 main을 붙잡지 않게 파일·이름·줄 사이에서 본다
import { setImmediate as nextTurn } from 'node:timers/promises'

export class TimeUp extends Error {}

export interface Clock {
  /** 시간이 지났으면 TimeUp을 던진다 */
  check(): void
  /** 오래 붙잡았으면 다른 일에 차례를 준다 */
  pause(): Promise<void>
}

/** now는 시험에서만 바꾼다 */
export function createClock(budgetMs: number, turnMs: number, now = (): number => performance.now()): Clock {
  const end = now() + budgetMs
  let turned = now()
  return {
    check() {
      if (now() > end) throw new TimeUp()
    },
    async pause() {
      if (now() - turned < turnMs) return
      await nextTurn()
      turned = now()
    }
  }
}

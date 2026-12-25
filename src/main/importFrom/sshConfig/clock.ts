// 설정을 읽는 데 쓰는 시간의 상한. 남이 만든 설정이 main을 붙잡지 않게 파일·이름·줄 사이에서 본다
import { setImmediate as nextTurn } from 'node:timers/promises'

export class TimeUp extends Error {}

export interface Clock {
  /** 시간이 지났으면 TimeUp을 던진다 */
  check(): void
  /** 오래 붙잡았으면 다른 일에 차례를 준다 */
  pause(): Promise<void>
}

export function createClock(budgetMs: number, turnMs: number): Clock {
  const end = performance.now() + budgetMs
  let turned = performance.now()
  return {
    check() {
      if (performance.now() > end) throw new TimeUp()
    },
    async pause() {
      if (performance.now() - turned < turnMs) return
      await nextTurn()
      turned = performance.now()
    }
  }
}

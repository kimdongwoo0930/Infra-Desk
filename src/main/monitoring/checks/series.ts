// 값 하나의 최근 것. 읽는 간격이 5초와 1분으로 섞여도 한쪽으로 쏠리지 않게 값이 덮는 시간으로 무게를 둔다. 순수한 계산
import { checkMaxGapMs, checkWindowMs } from '../../config/monitoring'

interface Point {
  at: number
  value: number
  /** 앞의 값부터 이 값까지(ms). 창의 첫 값은 0 */
  covers: number
}

export function createSeries(windowMs = checkWindowMs, maxGapMs = checkMaxGapMs) {
  let points: Point[] = []
  /** 끊기지 않고 값이 이어지기 시작한 때 */
  let since = 0

  const clear = (): void => void (points = [])

  return {
    clear,

    /** at은 되돌아가지 않는 시계 */
    add(at: number, value: number): void {
      const last = points.at(-1)
      if (!last || at - last.at > maxGapMs || at < last.at) {
        points = [{ at, value, covers: 0 }]
        since = at
        return
      }
      points.push({ at, value, covers: at - last.at })
      while (points[0]!.at <= at - windowMs) points.shift()
    },

    /**
     * 창 안의 [값, 무게(ms)]. 창이 다 차지 않았거나 마지막 값이 오래됐으면 undefined.
     * 아직 다 차지 않은 것과 오래된 것을 나누지 않는다: 둘 다 말할 수 없다
     */
    window(now: number): [value: number, weight: number][] | undefined {
      const last = points.at(-1)
      if (!last || now - last.at > maxGapMs || last.at - since < windowMs) return undefined
      const from = last.at - windowMs
      return points.map((p): [number, number] => [p.value, Math.min(p.covers, p.at - from)])
    }
  }
}

export type Series = ReturnType<typeof createSeries>

export function mean(window: readonly [number, number][]): number {
  let sum = 0
  let total = 0
  for (const [value, weight] of window) {
    sum += value * weight
    total += weight
  }
  return total > 0 ? sum / total : 0
}

/** 시간의 절반이 이 값 이하 */
export function median(window: readonly [number, number][]): number {
  const sorted = [...window].sort((a, b) => a[0] - b[0])
  const half = sorted.reduce((sum, [, weight]) => sum + weight, 0) / 2
  let seen = 0
  for (const [value, weight] of sorted) {
    seen += weight
    if (seen >= half && weight > 0) return value
  }
  return sorted.at(-1)?.[0] ?? 0
}

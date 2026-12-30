// 남은 기록에서 내는 것: 평소의 응답 시간(가운데 값)과 디스크가 늘어나는 빠르기. 순수한 계산
import type { DiskGrowth } from '../../../shared/models/overview'
import { usualMinSpanMs } from '../../config/monitoring'
import { diskGrowth } from '../history/growth'
import type { Line } from '../history/format'

export interface Usual {
  /** 기록이 짧으면 없다 */
  responseMs?: number
  growth?: DiskGrowth
}

/** lines는 시각 순서 */
export function usualOf(lines: readonly Line[]): Usual {
  const times: number[] = []
  let first: number | undefined
  let last = 0
  for (const { at, values } of lines) {
    if (values.responseMs === undefined) continue
    times.push(values.responseMs)
    first ??= at
    last = at
  }
  times.sort((a, b) => a - b)
  const growth = diskGrowth(lines)
  const middle = Math.floor(times.length / 2)
  const responseMs = times.length % 2 ? times[middle]! : (times[middle - 1]! + times[middle]!) / 2
  return { ...(first !== undefined && last - first >= usualMinSpanMs && { responseMs }), ...(growth && { growth }) }
}

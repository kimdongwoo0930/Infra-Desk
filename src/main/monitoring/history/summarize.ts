// 줄을 화면의 칸으로. 1h는 적은 그대로, 24h는 5분, 7d는 1시간. 칸마다 평균과 최고, 값이 없는 칸은 까닭
import type { HistoryBucket, HistoryGap, HistoryRange, MonitoringHistory } from '../../../shared/models/overview'
import { dayMs, hourMs, minuteMs } from '../../../shared/config/time'
import { METRICS, type Line } from './format'

export const RANGES: Record<HistoryRange, { spanMs: number; stepMs: number }> = {
  '1h': { spanMs: hourMs, stepMs: 0 },
  '24h': { spanMs: dayMs, stepMs: 5 * minuteMs },
  '7d': { spanMs: 7 * dayMs, stepMs: hourMs }
}

/** 줄 하나가 덮는 앞의 시간. 이보다 벌어진 사이는 기록이 없는 구간이다 */
const reach = (line: Line): number => line.intervalMin * minuteMs * 1.5

function bucket(at: number, lines: Line[]): HistoryBucket {
  const values: NonNullable<HistoryBucket['values']> = {}
  for (const metric of METRICS) {
    let sum = 0
    let count = 0
    let top = 0
    for (const line of lines) {
      const value = line.values[metric]
      if (value === undefined) continue
      sum += value
      count++
      top = Math.max(top, value, (metric === 'cpu' && line.cpuMax) || 0)
    }
    if (count > 0) values[metric] = [sum / count, top]
  }
  if (Object.keys(values).length > 0) return { at, values }
  // 까닭이 섞였으면 많은 것
  const gaps = new Map<HistoryGap, number>()
  for (const line of lines) if (line.gap) gaps.set(line.gap, (gaps.get(line.gap) ?? 0) + 1)
  const gap = [...gaps].sort((a, b) => b[1] - a[1])[0]?.[0]
  // 값도 까닭도 없는 줄만 있으면 읽지 못한 것
  return { at, gap: gap ?? (lines.length > 0 ? 'read' : 'off') }
}

/** lines는 시각 순서. from보다 앞의 것은 없어도 된다. first는 이 서버의 첫 기록(그 앞은 "앱 꺼짐"이 아니다) */
export function summarize(lines: Line[], range: HistoryRange, now: number, first = -Infinity): MonitoringHistory {
  const { spanMs, stepMs } = RANGES[range]
  const from = stepMs ? Math.floor((now - spanMs) / stepMs) * stepMs : now - spanMs
  const inside = lines.filter((line) => line.at >= from)
  if (!stepMs) {
    const buckets: HistoryBucket[] = []
    if (first === Infinity) return { from, to: now, stepMs, buckets }
    let last = Math.max(from, first)
    for (const line of inside) {
      if (line.at - last > reach(line)) buckets.push({ at: last, gap: 'off' })
      buckets.push(bucket(line.at, [line]))
      last = line.at
    }
    const newest = inside.at(-1)
    if (!newest || now - newest.at > reach(newest)) buckets.push({ at: last, gap: 'off' })
    return { from, to: now, stepMs, buckets }
  }

  const count = Math.ceil((now - from) / stepMs)
  const own: Line[][] = Array.from({ length: count }, () => [])
  for (const line of inside) own[Math.min(count - 1, Math.floor((line.at - from) / stepMs))]!.push(line)
  const buckets: HistoryBucket[] = []
  let next = 0
  for (let i = 0; i < count; i++) {
    const at = from + i * stepMs
    let found = own[i]!
    // 첫 기록이 있는 칸보다 앞
    if (at + stepMs <= first) {
      buckets.push({ at })
      continue
    }
    if (found.length === 0) {
      // 간격이 칸보다 길면 다음 줄이 이 칸의 평균이기도 하다
      while (next < inside.length && inside[next]!.at < at + stepMs) next++
      const line = inside[next]
      if (line && line.at - reach(line) < at) found = [line]
    }
    buckets.push(bucket(at, found))
  }
  return { from, to: now, stepMs, buckets }
}

// 모니터링 그래프의 계산. 눈금, 세로축, 선이 끊기는 곳, 커서가 가리키는 칸. 화면과 떨어진 것만 둔다
import type { HistoryBucket, HistoryGap, HistoryMetric, HistoryRange } from '../../../shared/models/overview'
import { dayMs, minuteMs } from '../../../shared/config/time'
import { monthDay } from './format'

export interface Axis {
  from: number
  to: number
  /** 칸의 길이. 0이면 적은 줄 그대로(1시간) */
  stepMs: number
}

/** 그 칸의 값을 그리는 가로 자리(시각). 긴 기간은 칸의 가운데 */
export const timeOf = (bucket: HistoryBucket, { stepMs, to }: Axis): number => Math.min(to, bucket.at + stepMs / 2)

export interface Point {
  at: number
  avg: number
  top: number
}

/** 값이 이어지는 구간들. 값이 없는 칸에서 끊는다 */
export function runs(buckets: readonly HistoryBucket[], metric: HistoryMetric, axis: Axis): Point[][] {
  const found: Point[][] = []
  let open = false
  for (const bucket of buckets) {
    const value = bucket.values?.[metric]
    if (value) {
      if (!open) found.push([])
      found.at(-1)!.push({ at: timeOf(bucket, axis), avg: value[0], top: value[1] })
    }
    open = value !== undefined
  }
  return found
}

export interface Blank {
  from: number
  to: number
  gap: HistoryGap
}

/** 바탕을 칠할 빈 구간. 같은 까닭이 이어지면 하나로. 첫 기록 앞의 칸은 까닭이 없어 칠하지 않는다 */
export function blanks(buckets: readonly HistoryBucket[], { from, to, stepMs }: Axis): Blank[] {
  const found: Blank[] = []
  buckets.forEach((bucket, i) => {
    const { at, gap } = bucket
    if (!gap) return
    let start = at
    let end = at + stepMs
    if (!stepMs) {
      // 적은 줄 그대로: 'off'는 마지막 줄에서 다음 줄의 앞까지, 나머지 줄은 그 앞의 시간을 뜻한다
      const before = buckets[i - 1]
      const after = buckets[i + 1]
      if (gap === 'off') end = after ? Math.max(at, after.at - minuteMs) : to
      else {
        start = before && before.gap !== 'off' ? before.at : at - minuteMs
        end = at
      }
    }
    start = Math.max(from, start)
    end = Math.min(to, end)
    if (end <= start) return
    const last = found.at(-1)
    if (last && last.gap === gap && start - last.to <= 1) last.to = end
    else found.push({ from: start, to: end, gap })
  })
  return found
}

export const GAP_LABEL: Record<HistoryGap, string> = {
  off: '앱 꺼짐',
  down: '응답 없음',
  auth: '인증 실패',
  tailscale: 'Tailscale 꺼짐',
  offline: '이 컴퓨터가 오프라인',
  read: '읽지 못함'
}

/** 기간의 평균과 최고 */
export function stats(buckets: readonly HistoryBucket[], metric: HistoryMetric): { avg: number; top: number } | undefined {
  let sum = 0
  let count = 0
  let top = 0
  for (const bucket of buckets) {
    const value = bucket.values?.[metric]
    if (!value) continue
    sum += value[0]
    count++
    top = Math.max(top, value[1])
  }
  return count ? { avg: sum / count, top } : undefined
}

/** 그 시각에 가장 가까운 칸 */
export function nearest(buckets: readonly HistoryBucket[], at: number, axis: Axis): number | undefined {
  let best: number | undefined
  let distance = Infinity
  buckets.forEach((bucket, i) => {
    const next = Math.abs(timeOf(bucket, axis) - at)
    if (next < distance) [best, distance] = [i, next]
  })
  return best
}

/** ←→로 옮긴 자리. 처음 누르면 가장 새 칸 */
export const moved = (at: number | undefined, by: number, count: number): number | undefined =>
  count === 0 ? undefined : at === undefined ? count - 1 : Math.min(count - 1, Math.max(0, at + by))

/** 세로축의 끝. 가운데 눈금도 읽기 좋은 수(1, 2, 4, 6, 10의 10제곱 배)에서 끊는다 */
export function niceMax(value: number, least = 1): number {
  const wanted = Math.max(value, least)
  const unit = 10 ** Math.floor(Math.log10(wanted))
  return [1, 2, 4, 6, 10].map((n) => n * unit).find((n) => n >= wanted * (1 - 1e-9))!
}

/** 네트워크의 세로축. 단위는 하나 */
export function rateAxis(top: number): { max: number; size: number; unit: 'KB/s' | 'MB/s' | 'GB/s' } {
  const [size, unit] = top >= 1024 ** 3 ? [1024 ** 3, 'GB/s' as const] : top >= 1024 ** 2 ? [1024 ** 2, 'MB/s' as const] : [1024, 'KB/s' as const]
  return { max: niceMax(top / size) * size, size, unit }
}

export interface Tick {
  at: number
  label: string
}

const two = (n: number): string => String(n).padStart(2, '0')
const hhmm = (date: Date): string => `${two(date.getHours())}:${two(date.getMinutes())}`

/** 가로 눈금. 이 컴퓨터의 시계에 맞춘다(서머타임인 곳에서도 시각의 글은 시계를 따른다) */
export function timeTicks(from: number, to: number, range: HistoryRange): Tick[] {
  const found: Tick[] = []
  if (range === '7d') {
    const start = new Date(from)
    for (let i = 0; i <= 8; i++) {
      // 날짜로 세어야 23시간이나 25시간인 날에도 자정이다
      const at = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i).getTime()
      if (at >= from && at <= to) found.push({ at, label: monthDay(at) })
    }
    return found
  }
  const every = range === '1h' ? minuteMs : 15 * minuteMs
  for (let at = Math.ceil(from / every) * every; at <= to; at += every) {
    const date = new Date(at)
    if (range === '1h') {
      if (date.getMinutes() % 15 === 0) found.push({ at, label: hhmm(date) })
    } else if (date.getMinutes() === 0 && date.getHours() % 6 === 0) {
      // 자정은 날짜로
      found.push({ at, label: date.getHours() === 0 ? monthDay(at) : hhmm(date) })
    }
  }
  return found
}

const WEEKDAYS = '일월화수목금토'

/** 말풍선의 시각. 긴 기간은 칸의 처음과 끝 */
export function bucketTime(at: number, stepMs: number): string {
  const date = new Date(at)
  if (!stepMs) return `${hhmm(date)}:${two(date.getSeconds())}`
  const day = `${monthDay(at)} (${WEEKDAYS[date.getDay()]})`
  const end = new Date(at + Math.min(stepMs, dayMs))
  return `${day} ${hhmm(date)}~${hhmm(end)}`
}

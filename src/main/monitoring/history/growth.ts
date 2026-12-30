// 디스크가 늘어나는 빠르기. 기록의 마운트별 쓴 양(한 시간에 한 번)에서 곧은 선의 기울기를 낸다. 처음과 끝만 견주지 않는다
import type { DiskGrowth } from '../../../shared/models/overview'
import { dayMs } from '../../../shared/config/time'
import { fullForecastMaxDays, fullForecastSpanMs, growthMinBytesPerDay, growthMinFit, growthMinSpanMs } from '../../config/monitoring'
import type { Line } from './format'

type Point = [at: number, used: number]

/** 가장 크게 한 번에 늘어난 것을 뺀다. 큰 파일을 한 번 올린 것은 "매일 는다"가 아니다 */
function withoutBiggestJump(points: Point[]): Point[] {
  let at = 0
  let jump = 0
  for (let i = 1; i < points.length; i++) {
    const rise = points[i]![1] - points[i - 1]![1]
    if (rise > jump) [at, jump] = [i, rise]
  }
  return jump === 0 ? points : points.map(([time, used], i): Point => [time, i < at ? used : used - jump])
}

/** 최소제곱의 기울기(하루에)와 선에 맞는 정도 */
function line(points: Point[]): { perDay: number; fit: number } {
  const n = points.length
  const meanX = points.reduce((sum, [at]) => sum + at, 0) / n
  const meanY = points.reduce((sum, [, used]) => sum + used, 0) / n
  let xx = 0
  let xy = 0
  let yy = 0
  for (const [at, used] of points) {
    const x = (at - meanX) / dayMs
    const y = used - meanY
    xx += x * x
    xy += x * y
    yy += y * y
  }
  return xx === 0 || yy === 0 ? { perDay: 0, fit: 0 } : { perDay: xy / xx, fit: (xy * xy) / (xx * yy) }
}

/** 말할 것이 있는 디스크 하나. 곧 차는 것이 먼저, 그다음은 빨리 느는 것. lines는 시각 순서 */
export function diskGrowth(lines: readonly Line[]): DiskGrowth | undefined {
  const mounts = new Map<string, { points: Point[]; total: number }>()
  let latest = -Infinity
  for (const { at, disks } of lines) {
    for (const [mount, used, total] of disks ?? []) {
      const found = mounts.get(mount) ?? { points: [], total }
      found.points.push([at, used])
      found.total = total
      mounts.set(mount, found)
      latest = at
    }
  }
  const found: DiskGrowth[] = []
  for (const [mount, { points, total }] of mounts) {
    const [began] = points[0]!
    const [ended, used] = points.at(-1)!
    // 떼어 낸 디스크의 옛 기록은 말하지 않는다
    if (ended !== latest || ended - began < growthMinSpanMs) continue
    const raw = line(points)
    const steady = line(withoutBiggestJump(points))
    const bytesPerDay = Math.min(raw.perDay, steady.perDay)
    if (bytesPerDay < growthMinBytesPerDay || steady.fit < growthMinFit) continue
    const days = Math.max(1, Math.round((total - used) / bytesPerDay))
    found.push({ mount, bytesPerDay, ...(ended - began >= fullForecastSpanMs && days <= fullForecastMaxDays && { fullInDays: days }) })
  }
  return found.sort((a, b) => (a.fullInDays ?? Infinity) - (b.fullInDays ?? Infinity) || b.bytesPerDay - a.bytesPerDay)[0]
}

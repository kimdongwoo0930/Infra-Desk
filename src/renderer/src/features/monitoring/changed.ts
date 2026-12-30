// 기간의 처음과 견주는 글. 화면 없이 시험한다
import type { HistoryRange, MonitoringHistory } from '../../../../shared/models/overview'

export const PERIOD: Record<HistoryRange, string> = { '1h': '1시간', '24h': '24시간', '7d': '7일' }

/** 그 기간에 "/"가 몇 %p 달라졌는지. 기간의 처음부터 기록이 있을 때만 */
export function changed(data: MonitoringHistory & { range: HistoryRange }): string | undefined {
  const first = data.buckets.findIndex((b) => b.values?.disk)
  const last = data.buckets.findLast((b) => b.values?.disk)
  if (data.range === '1h' || first < 0 || first > data.buckets.length / 10) return undefined
  // 그사이 접속하는 곳이 바뀌었으면 다른 컴퓨터의 값과 견주게 된다
  if (data.moved !== undefined && data.moved >= data.buckets[first]!.at) return undefined
  const by = Math.round(last!.values!.disk![0] - data.buckets[first]!.values!.disk![0])
  return by === 0 ? undefined : `${PERIOD[data.range]} 전보다 ${by > 0 ? '+' : ''}${by}%p`
}

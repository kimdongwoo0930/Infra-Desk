// 고른 기간의 기록. 새 것이 올 때까지 앞의 것을 둔다(깜빡이지 않게)
import { useEffect, useState } from 'react'
import type { HistoryRange, MetricPoint, MonitoringHistory } from '../../../../shared/models/overview'
import { hourMs, minuteMs } from '../../../../shared/config/time'
import { api } from '../../api'

export interface Loaded extends MonitoringHistory {
  range: HistoryRange
}

/** 긴 기간은 새 칸이 생길 때만 다시 읽는다 */
const STEP: Record<HistoryRange, number> = { '1h': minuteMs, '24h': 5 * minuteMs, '7d': hourMs }

export function useHistory(serverId: string, range: HistoryRange, recent: MetricPoint[]): Loaded | undefined {
  const [data, setData] = useState<Loaded>()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), minuteMs)
    return () => window.clearInterval(timer)
  }, [])
  // 1시간은 새 기록이 생기면 바로. 끊긴 서버는 새 점이 없어서 1분마다
  const key = range === '1h' ? `${recent.at(-1)?.at} ${Math.floor(now / STEP[range])}` : String(Math.floor(now / STEP[range]))
  useEffect(() => {
    let gone = false
    void api.monitoring.history(serverId, range).then((got) => !gone && setData({ ...got, range }))
    return () => void (gone = true)
  }, [serverId, range, key])
  return data
}

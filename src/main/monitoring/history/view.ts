// 모니터링 탭이 받는 한 기간의 기록: 칸, 첫 기록의 시각, 디스크가 늘어나는 빠르기
import type { DiskGrowth, HistoryRange, MonitoringHistory } from '../../../shared/models/overview'
import { diskGrowth } from './growth'
import { sinceMoved } from './format'
import type { History } from './store'
import { RANGES, summarize } from './summarize'

export async function historyView(history: Pick<History, 'read' | 'first'>, id: string, range: HistoryRange, now: number, known?: { growth?: DiskGrowth }): Promise<MonitoringHistory> {
  const { spanMs, stepMs } = RANGES[range]
  // 1시간은 자주 읽어서 그 기간만. 긴 것은 남은 기록을 다 읽어 늘어나는 빠르기도 낸다
  const lines = await history.read(id, stepMs ? 0 : now - spanMs)
  const first = stepMs ? lines[0]?.at : await history.first(id)
  // 그래프는 앞의 것도 그대로 보이고, 늘어나는 빠르기는 접속하는 곳이 바뀐 뒤의 줄만
  const { lines: here, moved } = sinceMoved(lines)
  // 확인이 낸 것이 있으면 어느 기간이든 그것을 쓴다. 없으면 긴 기간에 읽은 줄로
  const growth = known ? known.growth : stepMs ? diskGrowth(here) : undefined
  return { ...summarize(lines.filter((line) => !line.moved), range, now, first ?? Infinity), ...(first !== undefined && { first }), ...(growth && { growth }), ...(moved !== undefined && { moved }) }
}

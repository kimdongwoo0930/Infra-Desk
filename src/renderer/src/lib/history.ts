// 작은 그래프의 판단. 화면과 떨어진 계산만 둔다
import { graphMinSpanMs } from '../config/graph'
import { hourMs, minuteMs } from '../../../shared/config/time'

interface Read {
  at: number
  /** 이 점을 남길 때의 읽는 간격(ms) */
  interval: number
}

/** 두 점 사이가 읽는 간격의 1.5배보다 벌어진 빈 구간인지. 간격을 바꾼 앞뒤는 더 긴 쪽으로 본다 */
export const broken = (a: Read, b: Read): boolean => b.at - a.at > Math.max(a.interval, b.interval) * 1.5

const read = (p: { at: number; intervalMin: number }): Read => ({ at: p.at, interval: p.intervalMin * minuteMs })

export function measureHistory(
  history: { at: number; intervalMin: number }[],
  { readMin, connected, now }: { readMin: number; connected: boolean; now: number }
): { from: number; to: number; collecting: boolean; hasRecent: boolean } {
  const last = history.at(-1)
  // 기록이 제때 이어지고 있으면 마지막 기록이 오른쪽 끝. 끊겼거나 돌아와서 아직 못 남겼으면 지금
  const onTime = connected && last && !broken(read(last), { at: now, interval: readMin * minuteMs })
  const to = onTime ? last.at : now
  const from = to - hourMs
  const first = history.findIndex((p) => p.at >= from)
  if (first < 0) return { from, to, collecting: true, hasRecent: false }
  // 최근 1시간 안의 점 전부에, 바로 앞의 점이 이어져 있으면 그 하나를 더해 잰다. 중간에 끊겨도 다시 재지 않는다
  const before = history[first - 1]
  const start = before && !broken(read(before), read(history[first]!)) ? before : history[first]!
  return { from, to, collecting: last!.at - start.at <= graphMinSpanMs, hasRecent: true }
}

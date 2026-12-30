// 모니터링 기록을 언제 남기고 얼마나 두는지. 실제 모니터링을 만들 때도 같은 규칙을 쓴다
import { hourMs, minuteMs, secondMs } from '../config/time'

/**
 * 갱신 때마다 부른다. "읽는 간격 − 갱신 간격의 절반"이 지났으면 남긴다.
 * 실제 간격이 읽는 간격의 1.5배를 넘지 않아서, 멀쩡한 기록이 빈 구간으로 보이지 않는다
 */
export const recordDue = (lastAt: number | undefined, now: number, readMin: number, tickSec: number): boolean =>
  // 시계가 되돌아갔으면 바로. 안 그러면 되돌아간 만큼 기록이 멈춘다
  lastAt === undefined || now < lastAt || now - lastAt >= readMin * minuteMs - (tickSec * secondMs) / 2

/** 작은 그래프에 쓸 만큼만 둔다. 한 시간보다 앞의 점도 하나는 남겨 선을 잇는다 */
export function keepLastHour<T extends { at: number }>(history: T[], now: number): T[] {
  const first = history.findIndex((p) => now - p.at <= hourMs)
  return history.slice(Math.max(0, first - 1))
}

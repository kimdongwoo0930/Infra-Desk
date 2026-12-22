// 모니터링 기록을 언제 남기고 얼마나 두는지. 실제 모니터링을 만들 때도 같은 규칙을 쓴다

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/**
 * 갱신 때마다 부른다. "읽는 간격 − 갱신 간격의 절반"이 지났으면 남긴다.
 * 실제 간격이 읽는 간격의 1.5배를 넘지 않아서, 멀쩡한 기록이 빈 구간으로 보이지 않는다
 */
export const recordDue = (lastAt: number | undefined, now: number, readMin: number, tickSec: number): boolean =>
  lastAt === undefined || now - lastAt >= readMin * MINUTE - (tickSec * SECOND) / 2

/** 작은 그래프에 쓸 만큼만 둔다. 한 시간보다 앞의 점도 하나는 남겨 선을 잇는다 */
export function keepLastHour<T extends { at: number }>(history: T[], now: number): T[] {
  const first = history.findIndex((p) => now - p.at <= HOUR)
  return history.slice(Math.max(0, first - 1))
}

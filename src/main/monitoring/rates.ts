// 앞의 읽기와의 차이로 비율을 낸다. 믿을 수 없는 차이(재부팅, 줄어든 값, 너무 짧거나 긴 사이)는 값이 없다.
// 0으로 적지 않는다
import type { MetricsValues } from '../../shared/models/overview'
import type { Sample } from './sample'

export interface Gap {
  minSec: number
  maxSec: number
}

const percent = (part: number, whole: number): number => Math.min(100, Math.max(0, (part / whole) * 100))

/** 두 읽기에 다 있는 장치의 차이를 더한다. 하나라도 줄었으면(카운터 넘침, 장치가 바뀜) 믿지 않는다 */
function grown<T>(before: Map<string, T>, now: Map<string, T>, values: (value: T) => number[]): number[] | undefined {
  let sum: number[] | undefined
  for (const [name, value] of now) {
    const old = before.get(name)
    if (old === undefined) continue
    const from = values(old)
    const delta = values(value).map((n, i) => n - from[i]!)
    if (delta.some((n) => n < 0)) return undefined
    sum = sum ? sum.map((n, i) => n + delta[i]!) : delta
  }
  return sum
}

/** before와 now의 사이(초). 차이를 낼 수 없으면 undefined */
function elapsed(before: Sample, now: Sample, { minSec, maxSec }: Gap): number | undefined {
  if (before.time === undefined || now.time === undefined || before.bootId !== now.bootId) return undefined
  const seconds = now.time - before.time
  return seconds >= minSec && seconds <= maxSec ? seconds : undefined
}

export function values(now: Sample, before: Sample | undefined, gap: Gap): MetricsValues {
  const { cores, uptime, load, memory, swap, cpuPercent } = now
  const result: MetricsValues = {
    ...(cores !== undefined && { cores }),
    ...(uptime !== undefined && { uptime }),
    ...(load && { load }),
    ...(memory && { memory }),
    ...(swap && { swap }),
    ...(cpuPercent !== undefined && { cpu: { percent: cpuPercent } })
  }
  const seconds = before && elapsed(before, now, gap)
  if (!before || seconds === undefined) return result

  if (now.cpuTicks && before.cpuTicks) {
    const total = now.cpuTicks.total - before.cpuTicks.total
    const idle = now.cpuTicks.idle - before.cpuTicks.idle
    // iowait은 리눅스가 가끔 거꾸로 센다
    const iowait = Math.max(0, now.cpuTicks.iowait - before.cpuTicks.iowait)
    const steal = Math.max(0, now.cpuTicks.steal - before.cpuTicks.steal)
    // 바쁜 몫에는 steal도 든다(우리가 못 쓴 시간). iowait은 쉬는 것
    if (total > 0 && idle >= 0) result.cpu = { percent: percent(total - idle - iowait, total), iowait: percent(iowait, total), steal: percent(steal, total) }
  }
  const net = now.net && before.net && grown(before.net, now.net, (pair) => pair)
  if (net) result.network = { rxPerSec: net[0]! / seconds, txPerSec: net[1]! / seconds }
  const io = now.disk && before.disk && grown(before.disk, now.disk, (pair) => pair)
  if (io) result.diskIo = { readPerSec: io[0]! / seconds, writePerSec: io[1]! / seconds, totalPerSec: (io[0]! + io[1]!) / seconds }
  const total = now.diskTotal && before.diskTotal && grown(before.diskTotal, now.diskTotal, (bytes) => [bytes])
  if (total) result.diskIo = { totalPerSec: total[0]! / seconds }
  if (now.tcp && before.tcp) {
    const out = now.tcp.out - before.tcp.out
    const retrans = now.tcp.retrans - before.tcp.retrans
    // 보낸 것이 없으면 비율이 없다
    if (out > 0 && retrans >= 0) result.retransPercent = percent(retrans, out)
  }
  return result
}

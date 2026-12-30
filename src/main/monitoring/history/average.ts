// 지난 기록 뒤로 읽은 것을 모아 한 줄의 값으로. 쌓인 값(리눅스의 CPU, 네트워크, 디스크)은 지난 기록 때의 읽기와의
// 차이가 정확한 평균이다(화면의 앞 읽기와 따로 기억한다). 잰 값(메모리, 맥의 CPU, 응답 시간)은 읽은 것들의 평균
import type { HistoryMetric, MetricsReading, MetricsValues } from '../../../shared/models/overview'
import { minGapSec } from '../../config/monitoring'
import { values } from '../rates'
import type { Sample } from '../sample'
import type { Line } from './format'

const percentOf = (part?: { used: number; total: number }): number | undefined => (part && part.total > 0 ? (part.used / part.total) * 100 : undefined)

function metrics(read: MetricsValues & { responseMs?: number }): Line['values'] {
  const { cpu, memory, swap, network, diskIo, retransPercent, responseMs } = read
  const all: Record<HistoryMetric, number | undefined> = {
    cpu: cpu?.percent,
    cpuIowait: cpu?.iowait,
    cpuSteal: cpu?.steal,
    memory: percentOf(memory),
    swap: percentOf(swap),
    disk: undefined,
    rx: network?.rxPerSec,
    tx: network?.txPerSec,
    diskRead: diskIo?.readPerSec,
    diskWrite: diskIo?.writePerSec,
    diskIo: diskIo?.totalPerSec,
    responseMs,
    retransPercent
  }
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined))
}

export function createAverage() {
  /** 지난 기록 때의 읽기 */
  let base: Sample | undefined
  let sums = new Map<HistoryMetric, [sum: number, count: number]>()
  let cpuMax: number | undefined
  let latest: Sample | undefined

  return {
    add(reading: MetricsReading, sample: Sample | undefined): void {
      for (const [metric, value] of Object.entries(metrics(reading)) as [HistoryMetric, number][]) {
        const [sum, count] = sums.get(metric) ?? [0, 0]
        sums.set(metric, [sum + value, count + 1])
      }
      if (reading.cpu) cpuMax = Math.max(cpuMax ?? 0, reading.cpu.percent)
      if (sample) latest = sample
    },

    /** 한 줄의 값을 내고 다음 줄을 시작한다. maxSec: 견줄 수 있는 가장 긴 사이(일반 간격을 따른다) */
    take(maxSec: number): { values: Line['values']; cpuMax?: number } {
      const result: Line['values'] = {}
      for (const [metric, [sum, count]] of sums) result[metric] = sum / count
      if (base && latest && latest !== base) {
        const { cpu, network, diskIo, retransPercent } = values(latest, base, { minSec: minGapSec, maxSec })
        // 맥의 CPU는 쌓인 값이 아니라 위의 평균 그대로
        const exact = metrics({ ...(latest.cpuTicks && { cpu }), network, diskIo, retransPercent })
        Object.assign(result, exact)
      }
      const taken = { values: result, ...(cpuMax !== undefined && { cpuMax }) }
      base = latest
      sums = new Map()
      cpuMax = undefined
      return taken
    },

    /** 모은 것이 있는지 */
    get empty(): boolean {
      return sums.size === 0
    },

    /** 끊기거나 잠들었다. 앞의 것과 잇지 않는다 */
    reset(): void {
      base = latest = undefined
      sums = new Map()
      cpuMax = undefined
    }
  }
}

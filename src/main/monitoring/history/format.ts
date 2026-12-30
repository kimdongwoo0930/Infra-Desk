// 기록 한 줄. 한 줄은 일반 간격 동안의 평균이다. 키는 짧게. 서버의 이름·주소·사용자는 담지 않는다
import type { HistoryGap, HistoryMetric, MetricPoint } from '../../../shared/models/overview'
import { shown } from '../../../shared/rules/text'
import { disksMax, mountNameMaxChars } from '../../config/monitoring'

/** 줄의 모양이 바뀌면 올린다 */
export const FORMAT = 1

/** 줄에 적는 짧은 키 */
export const KEYS = {
  cpu: 'c',
  cpuIowait: 'w',
  cpuSteal: 's',
  memory: 'm',
  swap: 'sw',
  disk: 'd',
  rx: 'rx',
  tx: 'tx',
  diskRead: 'dr',
  diskWrite: 'dw',
  diskIo: 'di',
  responseMs: 'rt',
  retransPercent: 'rr'
} as const satisfies Record<HistoryMetric, string>

export const METRICS = Object.keys(KEYS) as HistoryMetric[]
const GAPS = new Set<string>(['down', 'auth', 'tailscale', 'offline', 'read'])
const percents = new Set<HistoryMetric>(['cpu', 'cpuIowait', 'cpuSteal', 'memory', 'swap', 'disk', 'retransPercent'])

export interface Line {
  at: number
  intervalMin: number
  values: Partial<Record<HistoryMetric, number>>
  /** 그 간격 동안 본 CPU의 최고. 평균과 다를 때만 */
  cpuMax?: number
  gap?: Exclude<HistoryGap, 'off'>
  /** 마운트별 [이름, 쓴 byte, 전체 byte]. 한 시간에 한 번 */
  disks?: [string, number, number][]
  /** 접속하는 곳(주소·포트)이나 신뢰하는 호스트 키가 바뀐 때의 표시. 값이 없다. 앞의 줄은 다른 컴퓨터의 것일 수 있다 */
  moved?: true
}

/** 마지막 표시 뒤의 줄. 앞의 것으로 이어 가는 계산(평소의 응답 시간, 디스크가 늘어나는 빠르기)은 이것만 쓴다. lines는 시각 순서 */
export function sinceMoved(lines: readonly Line[]): { lines: readonly Line[]; moved?: number } {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.moved) return { lines: lines.slice(i + 1), moved: lines[i]!.at }
  return { lines }
}

const round = (metric: HistoryMetric, value: number): number => (percents.has(metric) || metric === 'responseMs' ? Math.round(value * 10) / 10 : Math.round(value))

export function encode({ at, intervalMin, values, cpuMax, gap, disks, moved }: Line): string {
  const line: Record<string, unknown> = { v: FORMAT, t: at, i: intervalMin }
  for (const metric of METRICS) {
    const value = values[metric]
    if (value !== undefined && Number.isFinite(value)) line[KEYS[metric]] = round(metric, value)
  }
  if (cpuMax !== undefined && values.cpu !== undefined && round('cpu', cpuMax) > round('cpu', values.cpu)) line['cx'] = round('cpu', cpuMax)
  if (gap) line['x'] = gap
  if (disks) line['ds'] = disks
  if (moved) line['mv'] = 1
  return `${JSON.stringify(line)}\n`
}

const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** 모양이 틀린 줄은 undefined, 틀린 값은 그 값만 뺀다 */
export function decode(text: string): Line | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null) return undefined
  const found = raw as Record<string, unknown>
  const { v, t, i, x, cx, ds, mv } = found
  if (v !== FORMAT || !amount(t) || !amount(i) || i < 1 || i > 60) return undefined
  const values: Line['values'] = {}
  for (const metric of METRICS) {
    const value = found[KEYS[metric]]
    if (amount(value)) values[metric] = percents.has(metric) ? Math.min(100, value) : value
  }
  const disks = Array.isArray(ds)
    ? ds
        .slice(0, disksMax)
        .filter((d): d is [string, number, number] => Array.isArray(d) && typeof d[0] === 'string' && amount(d[1]) && amount(d[2]))
        .map(([mount, used, total]): [string, number, number] => [shown(mount, mountNameMaxChars), used, total])
    : undefined
  return {
    at: t,
    intervalMin: i,
    values,
    ...(amount(cx) && { cpuMax: Math.min(100, cx) }),
    ...(typeof x === 'string' && GAPS.has(x) && { gap: x as Line['gap'] }),
    ...(disks && { disks }),
    ...(mv === 1 && { moved: true as const })
  }
}

export const toPoint = ({ at, intervalMin, values }: Line): MetricPoint => ({ at, intervalMin, ...values })

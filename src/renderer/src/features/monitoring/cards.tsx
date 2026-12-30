// 모니터링의 카드: CPU, 메모리, 네트워크, 응답 시간, 디스크. 1시간은 지금 값이, 24시간·7일은 그 기간의 평균이 크게
import type { ReactNode } from 'react'
import type { DiskUsage, HistoryMetric, HistoryRange, ServerSnapshot } from '../../../../shared/models/overview'
import { Tip } from '../../components/ui/Tip'
import { cx } from '../../components/ui/cx'
import { UsageBar } from '../../components/ui/UsageBar'
import { iowaitNoteOver, stealNoteOver } from '../../config/metrics'
import { niceMax, rateAxis, stats } from '../../lib/chart'
import { gigabytes, percentOf, rate } from '../../lib/format'
import { TimeChart, type ChartProps, type Series } from './TimeChart'
import type { Loaded } from './useHistory'

/** 카드들이 함께 받는 것 */
export interface CardsData {
  data: Loaded
  /** 연결이 없으면 지금 값은 "—" */
  now: ServerSnapshot | null
  cursor: number | undefined
  onCursor: (at: number | undefined) => void
}

export const PERIOD: Record<HistoryRange, string> = { '1h': '1시간', '24h': '24시간', '7d': '7일' }

export function Panel({ title, tip, value, sub, action, children }: { title: string; tip?: string; value?: string; sub?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-4">
      <header className="mb-2 flex flex-wrap items-baseline gap-x-2.5">
        <Tip text={tip}>
          <h2 tabIndex={tip ? 0 : undefined} className="rounded-sm text-body font-bold">
            {title}
          </h2>
        </Tip>
        {value !== undefined && <span className="text-title tabular-nums">{value}</span>}
        {sub && <span className="text-small text-ink-muted tabular-nums">{sub}</span>}
        {action && <span className="ml-auto self-center">{action}</span>}
      </header>
      {children}
    </section>
  )
}

const percent = (value: number): string => `${Math.round(value)}%`
const percentTick = (value: number): string => (value === 100 ? '100%' : String(value))
const millis = (value: number): string => `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} ms`
const plain = (value: number): string => String(Math.round(value * 10) / 10)

const CPU: Series[] = [{ metric: 'cpu', label: 'CPU', area: true }]
const MEMORY: Series[] = [{ metric: 'memory', label: '메모리', area: true }]
const NETWORK: Series[] = [
  { metric: 'rx', label: '받음' },
  { metric: 'tx', label: '보냄', second: true }
]
const RESPONSE: Series[] = [{ metric: 'responseMs', label: '응답 시간', area: true }]

const emptyText = (data: Loaded): string | undefined => (data.buckets.some((b) => b.values) ? undefined : data.first === undefined ? '기록을 모으는 중' : undefined)

/** 그래프의 같은 부분 */
const shared = ({ data, cursor, onCursor }: CardsData): Pick<ChartProps, 'axis' | 'range' | 'buckets' | 'cursor' | 'onCursor' | 'empty'> => ({
  axis: data,
  range: data.range,
  buckets: data.buckets,
  cursor,
  onCursor,
  empty: emptyText(data)
})

/** 화면 낭독기의 요약 한 줄 */
function summary(title: string, data: Loaded, metric: HistoryMetric, format: (value: number) => string): string {
  const found = stats(data.buckets, metric)
  return `${title} 최근 ${PERIOD[data.range]} 그래프. ${found ? `평균 ${format(found.avg)}, 최고 ${format(found.top)}` : '기록 없음'}`
}

/** 큰 값: 1시간은 지금, 긴 기간은 평균 */
function headline(data: Loaded, metric: HistoryMetric, current: number | undefined, format: (value: number) => string): string {
  const value = data.range === '1h' ? current : stats(data.buckets, metric)?.avg
  return value === undefined ? '—' : format(value)
}

const longSub = (data: Loaded): string => `${PERIOD[data.range]} 평균`

export function CpuCard(props: CardsData) {
  const { data, now } = props
  const found = stats(data.buckets, 'cpu')
  const short = data.range === '1h'
  const iowait = short ? now?.cpuIowait : stats(data.buckets, 'cpuIowait')?.avg
  const steal = short ? now?.cpuSteal : stats(data.buckets, 'cpuSteal')?.avg
  const notes = [
    iowait !== undefined && iowait > iowaitNoteOver && `디스크를 기다린 몫 ${percent(iowait)}`,
    steal !== undefined && steal > stealNoteOver && `다른 이용자가 쓴 몫 ${percent(steal)}`
  ].filter(Boolean)
  return (
    <Panel
      title="CPU"
      value={headline(data, 'cpu', now?.cpuPercent, percent)}
      sub={found && (short ? `평균 ${percent(found.avg)} · 최고 ${percent(found.top)}` : `${longSub(data)} · 최고 ${percent(found.top)}`)}
    >
      <TimeChart {...shared(props)} summary={summary('CPU', data, 'cpu', percent)} series={CPU} max={100} tick={percentTick} format={percent} peaks />
      {notes.map((note) => (
        <p key={String(note)} className="mt-1 text-small text-ink-muted">
          {note}
        </p>
      ))}
    </Panel>
  )
}

export function MemoryCard(props: CardsData) {
  const { data, now } = props
  const ram = now?.memory
  const swap = now?.swap
  const sub =
    data.range === '1h'
      ? [ram && `${gigabytes(ram.used)} / ${gigabytes(ram.total)} GB`, swap && swap.used > 0 && `스왑 ${swap.used >= 1024 ** 3 ? `${gigabytes(swap.used)} GB` : `${Math.round(swap.used / 1024 ** 2)} MB`}`].filter(Boolean).join(' · ')
      : longSub(data)
  return (
    <Panel title="메모리" value={headline(data, 'memory', ram ? percentOf(ram.used, ram.total) : undefined, percent)} sub={sub}>
      <TimeChart {...shared(props)} summary={summary('메모리', data, 'memory', percent)} series={MEMORY} max={100} tick={percentTick} format={percent} />
    </Panel>
  )
}

export function NetworkCard(props: CardsData) {
  const { data, now } = props
  // 평균 선만 그려서 축도 평균의 최고에 맞춘다
  // 기록이 아주 많아도 던지지 않게 펼치지 않는다
  const top = data.buckets.reduce((most, b) => Math.max(most, b.values?.rx?.[0] ?? 0, b.values?.tx?.[0] ?? 0), 0)
  const { max, size, unit } = rateAxis(top)
  // 축의 글은 단위 하나로. 눈금 함수가 그대로면 그래프를 다시 그리지 않는다
  const tick = TICKS[unit]
  const value = headline(data, 'rx', now?.network?.rxPerSec, rate)
  return (
    <Panel
      title="네트워크"
      value={value}
      sub={value === '—' ? undefined : data.range === '1h' ? '받음 기준' : `받음 ${PERIOD[data.range]} 평균`}
      action={
        <span className="flex items-center gap-3 text-small text-ink-secondary">
          {NETWORK.map(({ label, second }) => (
            <span key={label} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={cx('h-[3px] w-2.5 rounded-full', second ? 'bg-chart-2' : 'bg-chart-1')} />
              {label}
            </span>
          ))}
        </span>
      }
    >
      <TimeChart {...shared(props)} summary={summary('받은 양', data, 'rx', rate)} series={NETWORK} max={max} tick={(v) => (v === max ? `${tick(v, size)} ${unit}` : tick(v, size))} format={rate} />
    </Panel>
  )
}

const inUnit = (value: number, size: number): string => plain(value / size)
const TICKS = { 'KB/s': inUnit, 'MB/s': inUnit, 'GB/s': inUnit }

export function ResponseCard(props: CardsData) {
  const { data, now } = props
  const short = data.range === '1h'
  const retrans = short ? now?.retransPercent : stats(data.buckets, 'retransPercent')?.avg
  const max = niceMax(stats(data.buckets, 'responseMs')?.top ?? 0, 10)
  return (
    <Panel
      title="응답 시간"
      tip="이 컴퓨터와 서버 사이를 오가는 데 걸린 시간이에요"
      value={headline(data, 'responseMs', now?.responseMs, millis)}
      sub={[!short && longSub(data), retrans !== undefined && `재전송 ${Math.round(retrans * 10) / 10}%`].filter(Boolean).join(' · ')}
    >
      <TimeChart {...shared(props)} summary={summary('응답 시간', data, 'responseMs', millis)} series={RESPONSE} max={max} tick={plain} format={millis} peaks />
    </Panel>
  )
}

/** "/" 먼저, 나머지는 이름순 */
const rootFirst = (a: DiskUsage, b: DiskUsage): number => Number(b.mount === '/') - Number(a.mount === '/') || a.mount.localeCompare(b.mount)

/** 그 기간에 "/"가 몇 %p 달라졌는지. 기간의 처음부터 기록이 있을 때만 */
function changed(data: Loaded): string | undefined {
  const first = data.buckets.findIndex((b) => b.values?.disk)
  const last = data.buckets.findLast((b) => b.values?.disk)
  if (data.range === '1h' || first < 0 || first > data.buckets.length / 10) return undefined
  const by = Math.round(last!.values!.disk![0] - data.buckets[first]!.values!.disk![0])
  return by === 0 ? undefined : `${PERIOD[data.range]} 전보다 ${by > 0 ? '+' : ''}${by}%p`
}

export function DiskPanel({ data, now, disks, old }: CardsData & { disks: DiskUsage[] | undefined; old: boolean }) {
  const short = data.range === '1h'
  const sorted = [...(disks ?? [])].sort(rootFirst)
  const root = sorted[0]
  const io = (metric: 'diskRead' | 'diskWrite' | 'diskIo'): number | undefined =>
    short ? (metric === 'diskRead' ? now?.diskIo?.readPerSec : metric === 'diskWrite' ? now?.diskIo?.writePerSec : now?.diskIo?.totalPerSec) : stats(data.buckets, metric)?.avg
  // 맥은 읽고 쓴 것을 나누지 못한다
  const split = data.buckets.some((b) => b.values?.diskRead) || now?.diskIo?.readPerSec !== undefined
  const boxes = (split ? ([['읽기', 'diskRead'], ['쓰기', 'diskWrite']] as const) : ([['읽기+쓰기', 'diskIo']] as const)).map(([label, metric]) => [label, io(metric)] as const)
  const { growth } = data
  return (
    <Panel
      title="디스크"
      value={root ? `${percentOf(root.used, root.total)}%` : '—'}
      sub={old ? '마지막 값' : (changed(data) ?? (sorted.length > 1 ? `마운트 ${sorted.length}개` : undefined))}
    >
      {!disks ? (
        <p className="text-body text-ink-secondary">{now?.disksFailed ? '디스크를 읽지 못했어요' : '아직 읽지 않았어요'}</p>
      ) : sorted.length === 0 ? (
        <p className="text-body text-ink-secondary">디스크를 찾지 못했어요</p>
      ) : (
        // 마운트가 많은 서버는 안에서 스크롤
        <ul aria-label="마운트" tabIndex={0} className="flex max-h-40 flex-col gap-2 overflow-y-auto rounded-sm">
          {sorted.map((disk) => (
            <li key={disk.mount}>
              <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
                <code title={disk.mount} className="max-w-full min-w-0 truncate text-code">
                  {disk.mount}
                </code>
                <span className="ml-auto text-body whitespace-nowrap text-ink-secondary tabular-nums">
                  {gigabytes(disk.used)} / {gigabytes(disk.total)} GB · <b className="text-ink">{percentOf(disk.used, disk.total)}%</b>
                </span>
              </p>
              <UsageBar label={`${disk.mount} 사용률`} percent={percentOf(disk.used, disk.total)} stale={old} />
            </li>
          ))}
        </ul>
      )}
      <dl className="mt-3 flex gap-2.5">
        {boxes.map(([label, value]) => (
          <div key={label} className="flex-1 rounded-md border border-line px-3 py-2">
            <dt className="text-small text-ink-muted">{short ? label : `${label} 평균`}</dt>
            <dd className="text-body tabular-nums">{value === undefined ? '—' : rate(value)}</dd>
          </div>
        ))}
      </dl>
      {growth && (
        <p className="mt-2 text-small break-keep text-ink-muted">
          <code className="text-code break-all">{growth.mount}</code>에서 하루 평균 {growthSize(growth.bytesPerDay)}씩 늘고 있어요
          {growth.fullInDays !== undefined && `. 이대로면 약 ${growth.fullInDays}일 뒤 가득 차요`}
        </p>
      )}
    </Panel>
  )
}

const growthSize = (bytes: number): string => (bytes >= 1024 ** 3 ? `${gigabytes(bytes)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`)

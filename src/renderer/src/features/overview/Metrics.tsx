// 지표 4칸. 누르면 모니터링 탭
import type { MetricPoint, ServerSnapshot, ServerStatus } from '../../../../shared/models'
import { cx } from '../../components/ui/cx'
import { Skeleton } from '../../components/ui/Skeleton'
import { Sparkline } from '../../components/ui/Sparkline'
import { recoverFocus } from '../../lib/focus'
import { clock, duration, gigabytes, percentOf, rate } from '../../lib/format'
import { useData } from '../../stores/data'
import { openTab } from '../../stores/ui'

/** 이보다 적으면 그래프 대신 "기록을 모으는 중" */
const MIN_POINTS = 5
const HOUR = 3_600_000

interface Metric {
  title: string
  corner: string
  value: string
  points?: { at: number; value: number }[]
  max?: number
}

export function Metrics({
  serverId,
  snapshot,
  history,
  status
}: {
  serverId: string
  /** null이면 한 번도 못 읽음 */
  snapshot: ServerSnapshot | null
  history: MetricPoint[]
  status: ServerStatus['kind']
}) {
  const normalMin = useData((s) => s.settings?.monitoring.normalMin ?? 1)
  const stale = status !== 'connected'
  // 연결돼 있으면 마지막 기록이 오른쪽 끝, 끊겼으면 지금까지가 빈 구간
  const to = stale ? Date.now() : (history.at(-1)?.at ?? Date.now())
  const from = to - HOUR
  const collecting = history.length < MIN_POINTS

  const metrics = build(snapshot, history, status)

  return (
    <div className="grid grid-cols-2 gap-3 @[45rem]:grid-cols-4">
      {metrics.map((m) => (
        <button
          key={m.title}
          type="button"
          title={m.corner || undefined}
          onClick={() => {
            openTab(serverId, 'monitoring')
            recoverFocus()
          }}
          className="flex min-w-0 cursor-pointer flex-col rounded-lg border border-line bg-surface p-4 text-left hover:bg-surface-hover"
        >
          {/* 마지막 값은 안 바뀌어서, 좁으면 잘라내지 않고 아랫줄로 내린다 */}
          <span className={cx('flex w-full items-baseline justify-between gap-x-2', stale && 'flex-wrap')}>
            <span className="flex-none text-small text-ink-muted">{m.title}</span>
            <span className="min-w-0 truncate text-caption text-ink-muted tabular-nums">{m.corner}</span>
          </span>
          <span className="mt-2 block w-full truncate text-title tabular-nums">{m.value}</span>
          <span className="mt-2 block h-9 w-full">
            {!snapshot || !m.points ? null : collecting ? (
              <span className="text-small text-ink-muted">기록을 모으는 중</span>
            ) : (
              <Sparkline
                label={`${m.title} 최근 1시간`}
                points={m.points}
                from={from}
                to={to}
                gap={normalMin * 60_000 * 1.5}
                max={m.max}
                stale={stale}
              />
            )}
          </span>
          <span className="sr-only">모니터링 열기</span>
        </button>
      ))}
    </div>
  )
}

function build(snapshot: ServerSnapshot | null, history: MetricPoint[], status: ServerStatus['kind']): Metric[] {
  const stale = status !== 'connected'
  const series = (pick: (p: MetricPoint) => number) => history.map((p) => ({ at: p.at, value: pick(p) }))
  const titles = ['CPU', '메모리', '디스크 (/)', status === 'unreachable' || status === 'auth-failed' ? '업타임' : '네트워크']
  if (!snapshot) return titles.map((title) => ({ title, corner: '', value: '—' }))

  const root = snapshot.disks.find((d) => d.mount === '/') ?? snapshot.disks[0]
  const memory = percentOf(snapshot.memory.used, snapshot.memory.total)
  const disk = root ? percentOf(root.used, root.total) : 0
  const last = (value: string): string => `마지막 ${clock(snapshot.readAt)} · ${value}`
  const now = (corner: string, value: string, lastValue: string) =>
    stale ? { corner: last(lastValue), value: '—' } : { corner, value }

  const fourth: Metric =
    titles[3] === '업타임'
      ? { title: '업타임', corner: last(duration(snapshot.readAt - snapshot.facts.bootedAt)), value: '—' }
      : {
          title: '네트워크',
          ...now('받음', rate(snapshot.network.rxPerSec), rate(snapshot.network.rxPerSec)),
          points: series((p) => p.rx),
          max: Math.max(...history.map((p) => p.rx), 1)
        }

  return [
    {
      title: 'CPU',
      ...now(history.length < MIN_POINTS ? '방금' : '최근 1시간', `${snapshot.cpuPercent}%`, `${snapshot.cpuPercent}%`),
      points: series((p) => p.cpu)
    },
    {
      title: '메모리',
      ...now(`${gigabytes(snapshot.memory.used)} / ${gigabytes(snapshot.memory.total)} GB`, `${memory}%`, `${memory}%`),
      points: series((p) => p.memory)
    },
    {
      title: '디스크 (/)',
      ...now(root ? `${gigabytes(root.used)} / ${gigabytes(root.total)} GB` : '', `${disk}%`, `${disk}%`),
      points: series((p) => p.disk)
    },
    fourth
  ]
}

export function MetricsGhost() {
  return (
    <div className="grid grid-cols-2 gap-3 @[45rem]:grid-cols-4">
      {['CPU', '메모리', '디스크 (/)', '네트워크'].map((title) => (
        <div key={title} className="flex min-w-0 flex-col rounded-lg border border-line bg-surface p-4">
          <span className="flex items-center justify-between">
            <span className="text-small text-ink-muted">{title}</span>
            <Skeleton className="h-2 w-15" />
          </span>
          <span className="mt-2 flex h-7.5 items-center">
            <Skeleton className="h-5.5 w-14" />
          </span>
          <Skeleton className="mt-2 h-9 w-full" />
        </div>
      ))}
    </div>
  )
}

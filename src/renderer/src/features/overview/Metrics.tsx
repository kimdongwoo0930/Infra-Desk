// 지표 4칸. 누르면 모니터링 탭
import { features } from '../../api'
import { type MetricPoint, type ServerSnapshot, type ServerStatus } from '../../../../shared/models'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { stealNoteOver } from '../../config/metrics'
import { Sparkline, type SparkPoint } from '../../components/ui/Sparkline'
import { recoverFocus } from '../../lib/focus'
import { clock, duration, gigabytes, percentOf, rate } from '../../lib/format'
import { measureHistory } from '../../lib/history'
import { useData } from '../../stores/data'
import { openMonitoring } from '../../stores/ui'
import { minuteMs } from '../../../../shared/config/time'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'

interface Metric {
  title: string
  corner: string
  value: string
  points?: SparkPoint[]
  max?: number
  /** 값 앞의 표시. read는 화면 낭독기가 대신 읽는 말 */
  mark?: { text: string; read: string }
  /** 말풍선 */
  tip?: string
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
  const stale = status !== 'connected'
  const readMin = useData((s) => s.settings?.monitoring.normalMin ?? DEFAULT_SETTINGS.monitoring.normalMin)
  const { from, to, collecting, hasRecent } = measureHistory(history, { readMin, connected: !stale, now: Date.now() })
  // 읽지 못하는 서버는 모으고 있지 않으니, 있는 만큼 그린다
  const note = stale
    ? hasRecent ? null : '기록이 없어요'
    : collecting ? '기록을 모으는 중' : null

  const metrics = build(snapshot, history, status, collecting)
  // 상태를 읽지 않는 동안에는 그래프 자리도 비운다
  if (status === 'unknown') for (const metric of metrics) delete metric.points

  return (
    <div className="grid grid-cols-2 gap-3 @[45rem]:grid-cols-4">
      {metrics.map((m) => (
        <Tip key={m.title} text={m.tip}>
          <button
            type="button"
            // 화면 낭독기는 이 이름만 읽는다. 값이 바뀌어도 알리지 않는다
            aria-label={[m.title, m.mark?.read, m.value === '—' ? m.corner || '값 없음' : `${m.value}${m.mark && m.corner !== m.mark.read ? `, ${m.corner}` : ''}`].filter(Boolean).join(' ') + ', 모니터링 열기'}
            onClick={() => {
              openMonitoring(serverId, m.title === 'CPU' ? 'cpu' : m.title === '메모리' ? 'memory' : undefined)
              recoverFocus()
            }}
            className="flex min-w-0 cursor-pointer flex-col rounded-lg border border-line bg-surface p-4 text-left hover:bg-surface-hover"
          >
            {/* 좁으면 오른쪽 글을 잘라내지 않고 아랫줄로 내린다 */}
            <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2">
              <span className="flex-none text-small text-ink-muted">{m.title}</span>
              <span className="text-caption text-ink-muted tabular-nums">{m.corner}</span>
            </span>
            <span className="mt-2 block w-full truncate text-title tabular-nums">
              {m.mark && <span className="text-ink-muted">{m.mark.text} </span>}
              {m.value}
            </span>
            <span className="mt-2 block h-9 w-full">
              {!m.points ? null : note ? (
                <span className="text-small text-ink-muted">{note}</span>
              ) : (
                <Sparkline label={`${m.title} 최근 1시간`} points={m.points} from={from} to={to} max={m.max} stale={stale} />
              )}
            </span>
          </button>
        </Tip>
      ))}
    </div>
  )
}

/** 1 GB가 안 되면 MB */
const bytes = (value: number): string => (value >= 1024 ** 3 ? `${gigabytes(value)} GB` : `${Math.round(value / 1024 ** 2)} MB`)

function build(
  snapshot: ServerSnapshot | null,
  history: MetricPoint[],
  status: ServerStatus['kind'],
  collecting: boolean
): Metric[] {
  const stale = status !== 'connected'
  // 값이 없는 점은 뺀다. 그 자리는 간격이 벌어지면 끊겨 보인다
  const series = (pick: (p: MetricPoint) => number | undefined) =>
    history.flatMap((p) => {
      const value = pick(p)
      return value === undefined ? [] : [{ at: p.at, value, interval: p.intervalMin * minuteMs }]
    })
  const titles = ['CPU', '메모리', '디스크 (/)', status === 'unreachable' || status === 'auth-failed' ? '업타임' : '네트워크']
  // 모니터링이 아직 없다. 빈 값이 못 읽은 것처럼 보이지 않게
  if (!features.metrics) return titles.map((title) => ({ title, corner: '아직 할 수 없어요', value: '—' }))
  if (!snapshot) {
    return titles.map((title) => ({ title, corner: '', value: '—', points: title === '업타임' ? undefined : [] }))
  }

  const { disks, memory: ram, network, cpuPercent, facts } = snapshot
  const root = disks?.find((d) => d.mount === '/') ?? disks?.[0]
  const last = (value: string): string => `마지막 ${clock(snapshot.readAt)} · ${value}`
  // 읽지 못한 값은 "—". 0으로 보이지 않게
  const now = (corner: string, value: string | undefined) =>
    value === undefined ? { corner: '', value: '—' } : stale ? { corner: last(value), value: '—' } : { corner, value }
  const percent = (part?: { used: number; total: number }) => (part ? `${percentOf(part.used, part.total)}%` : undefined)

  // 단위는 최근 1시간의 최댓값으로 정해서 갱신마다 바뀌지 않게 한다
  const rxMax = history.reduce((most, p) => Math.max(most, p.rx ?? 0), 0)
  const rx = network && rate(network.rxPerSec, rxMax || network.rxPerSec)
  const fourth: Metric =
    titles[3] === '업타임'
      ? { title: '업타임', corner: facts.bootedAt === undefined ? '' : last(duration(snapshot.readAt - facts.bootedAt)), value: '—' }
      : {
          title: '네트워크',
          // 응답 시간을 모르면 "받음"
          ...now(snapshot.responseMs === undefined ? '받음' : `응답 ${Math.max(1, Math.round(snapshot.responseMs))} ms`, rx),
          ...(rx === undefined && snapshot.responseMs !== undefined && !stale && { corner: `응답 ${Math.max(1, Math.round(snapshot.responseMs))} ms` }),
          ...(rx !== undefined && !stale && { mark: { text: '↓', read: '받음' } }),
          points: series((p) => p.rx),
          max: Math.max(rxMax, 1)
        }

  const { cpuSteal, swap } = snapshot
  return [
    {
      title: 'CPU',
      ...(!stale && cpuSteal !== undefined && cpuSteal > stealNoteOver && { tip: `다른 이용자가 쓴 몫 ${Math.round(cpuSteal)}%` }),
      ...now(collecting ? '방금' : '최근 1시간', cpuPercent === undefined ? undefined : `${cpuPercent}%`),
      points: series((p) => p.cpu)
    },
    {
      title: '메모리',
      ...(!stale && swap && swap.used > 0 && { tip: `스왑 ${bytes(swap.used)} / ${bytes(swap.total)}를 쓰고 있어요` }),
      ...now(ram ? `${gigabytes(ram.used)} / ${gigabytes(ram.total)} GB` : '', percent(ram)),
      points: series((p) => p.memory)
    },
    {
      title: '디스크 (/)',
      ...now(root ? `${gigabytes(root.used)} / ${gigabytes(root.total)} GB` : '', percent(root)),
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

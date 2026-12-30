// 서버의 모니터링 탭. 머리글과 기간 → (끊겼으면 상태 한 줄) → 두 칸의 카드. 계산은 lib/chart.ts와 main의 기록
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { Server, ServerOverview, ServerStatus } from '../../../../shared/models'
import type { HistoryBucket, HistoryRange, ServerSnapshot } from '../../../../shared/models/overview'
import { api } from '../../api'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Skeleton } from '../../components/ui/Skeleton'
import { percentOf } from '../../lib/format'
import { osText } from '../../lib/osText'
import { unreadText } from '../../lib/unread'
import { useData } from '../../stores/data'
import { settledStatus } from '../../stores/statusWatch'
import { useUi } from '../../stores/ui'
import { ServerChecks } from '../checks/ServerChecks'
import { boxOf } from '../overview/statusBox'
import { CpuCard, DiskPanel, MemoryCard, NetworkCard, ResponseCard, type CardsData } from './cards'
import { PERIOD } from './changed'
import { Programs } from './Programs'
import { useHistory, type Loaded } from './useHistory'

const RANGES = (Object.keys(PERIOD) as HistoryRange[]).map((value) => ({ value, label: PERIOD[value] }))

/** 1시간의 오른쪽 끝에 지금 값을 잇는다 */
function withNow(data: Loaded, now: ServerSnapshot | null): Loaded {
  if (data.range !== '1h' || !now || now.readAt <= (data.buckets.at(-1)?.at ?? 0)) return data
  const values: NonNullable<HistoryBucket['values']> = {}
  const put = (key: keyof typeof values, value: number | undefined): void => void (value !== undefined && (values[key] = [value, value]))
  put('cpu', now.cpuPercent)
  put('memory', now.memory && percentOf(now.memory.used, now.memory.total))
  put('rx', now.network?.rxPerSec)
  put('tx', now.network?.txPerSec)
  put('responseMs', now.responseMs)
  if (Object.keys(values).length === 0) return data
  const to = Math.max(data.to, now.readAt)
  return { ...data, from: data.from + (to - data.to), to, buckets: [...data.buckets, { at: now.readAt, values }] }
}

export function Monitoring({ server }: { server: Server }) {
  const status = useData((s) => s.statuses[server.id]) ?? ({ kind: 'checking' } as ServerStatus)
  const [overview, setOverview] = useState<ServerOverview>()
  useLayoutEffect(() => api.monitoring.watch(server.id, setOverview), [server.id])
  const range = useUi((s) => s.monitoringRange)
  // 다시 확인하는 동안에는 보이던 화면 그대로 둔다
  const shown = status.kind === 'checking' ? (settledStatus(server.id) ?? status) : status
  const connected = shown.kind === 'connected' || shown.kind === 'checking'
  const snapshot = overview?.snapshot ?? null
  const live = connected ? snapshot : null

  const history = useHistory(server.id, range, overview?.lastHour ?? NONE)
  const data = useMemo(() => history && withNow(history, history.range === '1h' ? live : null), [history, history?.range === '1h' ? live : null])
  const [cursor, setCursor] = useState<number>()
  const onCursor = useCallback((at: number | undefined) => setCursor(at), [])
  useEffect(() => setCursor(undefined), [range])

  const offline = !connected ? boxOf(server, shown, osText)?.title : undefined
  const cards: CardsData | undefined = data && { data, now: live, cursor, onCursor }

  return (
    <div className="@container flex flex-col gap-4 p-7">
      <Head server={server} connected={status.kind === 'connected'} snapshot={snapshot} unread={overview?.unread} range={range} />
      <ServerChecks key={server.id} checks={overview && (overview.checks ?? NONE)} />
      {!connected && (
        <p role="status" className="text-body text-ink-secondary">
          {offline ?? (shown.kind === 'tailscale-off' ? 'Tailscale이 꺼져 있어요' : '연결돼 있지 않아요')}
        </p>
      )}
      {data && data.range !== '1h' && data.buckets.some((b) => b.gap === 'off') && <OffNote />}
      {cards ? (
        <div className="grid grid-cols-1 items-start gap-3 @[46rem]:grid-cols-2">
          <CpuCard {...cards} />
          <MemoryCard {...cards} />
          <NetworkCard {...cards} />
          <ResponseCard {...cards} />
          <DiskPanel {...cards} disks={snapshot?.disks} old={!connected || Boolean(snapshot?.disksFailed)} />
          <Programs connected={connected} programs={live?.programs} failed={Boolean(live?.programsFailed)} />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 @[46rem]:grid-cols-2">
          {['CPU', '메모리', '네트워크', '응답 시간'].map((title) => (
            <div key={title} className="rounded-lg border border-line bg-surface p-4">
              <p className="mb-2 text-body font-bold">{title}</p>
              <Skeleton className="h-37 w-full" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const NONE: never[] = []

function Head({ server, connected, snapshot, unread, range }: { server: Server; connected: boolean; snapshot: ServerSnapshot | null; unread: ServerOverview['unread']; range: HistoryRange }) {
  const info = useData((s) => s.infos[server.id])
  const seconds = useData((s) => s.settings?.monitoring.watchingSec)
  const minutes = useData((s) => s.settings?.monitoring.normalMin ?? 1)
  const every = `${minutes}분`
  const facts = snapshot?.facts
  const line = [server.name, facts?.os ?? info?.os, facts?.arch ?? info?.arch, facts?.cores === undefined ? '' : `${facts.cores}코어`].filter(Boolean).join(' · ')
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h1 className="text-title">모니터링</h1>
        <p title={line} className="truncate text-body text-ink-muted">
          {line}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {connected && unread && (
          <p role="status" className="text-small text-warning">
            {unreadText(unread)}
          </p>
        )}
        {connected && !unread && (
          <p className="flex items-center gap-2 text-small text-ink-secondary">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            {range === '1h' ? `${seconds}초마다 갱신 중 · 기록은 ${every} 단위` : `${every}마다 기록 중`}
          </p>
        )}
        <SegmentedControl label="기간" value={range} onValueChange={(monitoringRange) => useUi.setState({ monitoringRange })} options={RANGES} />
      </div>
    </header>
  )
}

function OffNote() {
  const days = useData((s) => s.settings?.monitoring.keepDays)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-surface px-4 py-2.5 text-body">
      <span aria-hidden="true" className="h-3.5 w-6 flex-none rounded-sm bg-surface-selected" />
      <p className="min-w-0 flex-1 break-keep text-ink-secondary">회색 구간은 앱이 꺼져 있던 시간이에요. 서버에 아무것도 설치하지 않아서 그동안은 기록이 없어요</p>
      {days !== undefined && <span className="text-small text-ink-muted">기록 {days}일 보관</span>}
    </div>
  )
}

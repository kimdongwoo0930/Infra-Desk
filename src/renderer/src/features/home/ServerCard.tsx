// 서버 한 대의 카드. 어디를 눌러도 개요로 가고, 키보드는 이름의 버튼으로. 올리거나 포커스가 오면 작은 버튼이 뜬다
import { ChartLine, KeyRound, RefreshCw, Terminal, TriangleAlert } from 'lucide-react'
import { memo, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import type { Server, ServerStatus } from '../../../../shared/models'
import type { HomeCard, ServerCheck, ServerSummary } from '../../../../shared/models/overview'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'
import { minuteMs } from '../../../../shared/config/time'
import { features } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { Skeleton } from '../../components/ui/Skeleton'
import { Sparkline } from '../../components/ui/Sparkline'
import { StatusDot } from '../../components/ui/StatusDot'
import { Tip } from '../../components/ui/Tip'
import { UsageBar } from '../../components/ui/UsageBar'
import { recoverFocus } from '../../lib/focus'
import { clock, uptime } from '../../lib/format'
import { measureHistory } from '../../lib/history'
import { useOnline } from '../../lib/online'
import { osText } from '../../lib/osText'
import { unreadText } from '../../lib/unread'
import { useNow } from '../../lib/useNow'
import { useData } from '../../stores/data'
import { settledStatus } from '../../stores/statusWatch'
import { openMonitoring, openTab, selectServer } from '../../stores/ui'
import { checkTip, checkTitle } from '../checks/text'
import { openEdit } from '../edit-server/store'
import { recheck } from '../overview/ServerStatusBox'
import type { BoxAction } from '../overview/statusBox'
import { useStatusRequest } from '../overview/statusRequest'
import { cardView, type CardView } from './cardModel'

const CHECKING: ServerStatus = { kind: 'checking' }

/** 카드를 누른 것으로 치지 않는다 */
const only = (act: () => void) => (event: MouseEvent) => {
  event.stopPropagation()
  act()
}

const open = (serverId: string): void => {
  selectServer(serverId, 'overview')
  recoverFocus()
}

function run(serverId: string, action: BoxAction['id']): void {
  if (action === 'recheck') return void recheck(serverId)
  if (action === 'reset-auth') return openEdit(serverId, true)
  // 답을 물어야 하는 것은 개요의 상태 상자가 이어 간다
  useStatusRequest.setState({ pending: { serverId, action } })
  open(serverId)
}

export const ServerCard = memo(function ServerCard({ server, group, card }: { server: Server; group: string; card: HomeCard | undefined }) {
  const status = useData((s) => s.statuses[server.id]) ?? CHECKING
  const online = useOnline()
  const summary = useData((s) => s.summaries[server.id])
  // 다시 확인하는 동안에는 보이던 것 그대로 둔다
  const checking = status.kind === 'checking'
  const shown = checking ? (settledStatus(server.id) ?? status) : status
  const view = cardView(server, shown, online, card, osText)

  // 누르던 버튼이 상태가 바뀌어 사라지면 이름으로
  const name = useRef<HTMLButtonElement>(null)
  const inside = useRef(false)
  useLayoutEffect(() => {
    if (inside.current && (!document.activeElement || document.activeElement === document.body)) name.current?.focus()
  }, [view.state])

  const label = view.state === 'off' ? view.label : '연결됨'
  return (
    <li className="min-w-0">
      <div
        onClick={() => open(server.id)}
        onFocus={() => (inside.current = true)}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) inside.current = false
        }}
        className="group relative flex h-full min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-line bg-surface p-3.5 hover:bg-surface-hover"
      >
        <div className="flex min-w-0 items-center gap-2">
          <StatusDot status={view.kind} label={label} decorative />
          <button ref={name} type="button" title={server.name} className="min-w-0 cursor-pointer truncate rounded-sm text-left font-bold text-ink">
            {server.name}
          </button>
          <span title={group} className="min-w-0 flex-1 truncate text-small text-ink-muted">
            {group}
          </span>
        </div>
        {/* 안 보이는 동안에도 탭으로는 닿는다. 그동안 눌리지는 않는다 */}
        <div className="pointer-events-none absolute top-2 right-2 flex gap-1 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          {features.terminal && view.kind === 'connected' && (
            <IconButton variant="secondary" size="sm" className="bg-surface" icon={<Terminal />} label={`${server.name} 터미널 열기`} onClick={only(() => (openTab(server.id, 'terminal'), recoverFocus()))} />
          )}
          {features.metrics && (
            <IconButton variant="secondary" size="sm" className="bg-surface" icon={<ChartLine />} label={`${server.name} 모니터링`} onClick={only(() => (openMonitoring(server.id), recoverFocus()))} />
          )}
        </div>
        {view.state === 'off' ? (
          <Off server={server} view={view} checking={checking} />
        ) : view.state === 'ghost' ? (
          <Ghost />
        ) : (
          <Live server={server} summary={summary} card={card} />
        )}
        <Worst checks={summary?.checks} />
      </div>
    </li>
  )
})

function Live({ server, summary, card }: { server: Server; summary: ServerSummary | undefined; card: HomeCard | undefined }) {
  const info = useData((s) => s.infos[server.id])
  const readMin = useData((s) => s.settings?.monitoring.normalMin ?? DEFAULT_SETTINGS.monitoring.normalMin)
  const now = useNow(minuteMs)
  const bootedAt = info?.bootedAt ?? card?.bootedAt
  const line = [info?.os, bootedAt === undefined ? undefined : uptime(bootedAt, Math.max(now, bootedAt))].filter(Boolean).join(' · ')
  const history = card?.lastHour ?? []
  const { from, to, collecting } = measureHistory(history, { readMin, connected: true, now: Date.now() })
  const graph = (title: string, key: 'cpu' | 'memory', percent: number | undefined): ReactNode => (
    <div className="min-w-0">
      <p className="flex items-baseline justify-between gap-2 text-small">
        <span className="text-ink-muted">{title}</span>
        <b className="tabular-nums">{percent === undefined ? '—' : `${percent}%`}</b>
      </p>
      <div className="mt-1 h-9">
        {collecting ? (
          <span className="text-small text-ink-muted">기록을 모으는 중</span>
        ) : (
          <Sparkline
            label={`${server.name} ${title} 최근 1시간`}
            points={history.flatMap((p) => (p[key] === undefined ? [] : [{ at: p.at, value: p[key], interval: p.intervalMin * minuteMs }]))}
            from={from}
            to={to}
          />
        )}
      </div>
    </div>
  )
  return (
    <>
      <p title={line} className="-mt-1.5 min-h-4 truncate text-small text-ink-muted">
        {line}
      </p>
      <div className="grid grid-cols-2 gap-3">
        {graph('CPU', 'cpu', summary?.cpuPercent)}
        {graph('메모리', 'memory', summary?.memoryPercent)}
      </div>
      <div className="flex items-center gap-2.5 text-small">
        <span className="flex-none text-ink-muted">디스크</span>
        <span className="min-w-0 flex-1">{summary?.diskPercent !== undefined && <UsageBar label={`${server.name} 디스크`} percent={summary.diskPercent} />}</span>
        <b className="flex-none tabular-nums">{summary?.diskPercent === undefined ? '—' : `${summary.diskPercent}%`}</b>
      </div>
      {card?.unread && <p className="text-small text-warning">{unreadText(card.unread)}</p>}
    </>
  )
}

function Ghost() {
  return (
    <div aria-label="읽는 중" role="img" className="flex flex-col gap-2">
      <Skeleton className="h-3 w-32" />
      <div className="grid grid-cols-2 gap-3">
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
      <Skeleton className="h-3 w-full" />
    </div>
  )
}

function Off({ server, view, checking }: { server: Server; view: Extract<CardView, { state: 'off' }>; checking: boolean }) {
  const action = view.action
  const busy = checking && action?.id === 'recheck'
  return (
    <>
      <p title={view.line} className={cx('-mt-1.5 truncate text-small', view.kind === 'key-changed' ? 'text-danger' : 'text-ink-muted')}>
        {view.line}
      </p>
      {view.note && (
        <p title={view.note} className="line-clamp-2 text-small break-words text-ink-secondary">
          {view.note}
        </p>
      )}
      {(view.lastAt !== undefined || action) && (
        <div className="mt-auto flex flex-col gap-2">
          {view.lastAt !== undefined && <p className="text-small text-ink-muted">마지막 값 {clock(view.lastAt)}</p>}
          {action && (
            <Button
              size="sm"
              className="w-full"
              icon={action.id === 'recheck' ? <RefreshCw /> : action.id === 'reset-auth' || action.id === 'ask-password' ? <KeyRound /> : undefined}
              aria-disabled={busy || undefined}
              onClick={only(() => busy || run(server.id, action.id))}
            >
              {busy ? '확인 중' : action.label}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

/** 가장 심한 것 한 줄. 나머지는 말풍선에 */
function Worst({ checks }: { checks: ServerCheck[] | undefined }) {
  const worst = checks?.[0]
  if (!worst) return null
  return (
    <Tip text={checkTip(checks!)}>
      <div tabIndex={0} className="mt-auto flex items-start gap-1.5 rounded-sm border-t border-line pt-2 text-small">
        <TriangleAlert aria-hidden="true" className={cx('mt-0.5 size-3.5 flex-none', worst.danger ? 'text-danger' : 'text-warning')} />
        <span className="line-clamp-2 min-w-0 flex-1 break-words">{checkTitle(worst)}</span>
        {checks!.length > 1 && <span className="flex-none text-ink-muted">외 {checks!.length - 1}개</span>}
      </div>
    </Tip>
  )
}

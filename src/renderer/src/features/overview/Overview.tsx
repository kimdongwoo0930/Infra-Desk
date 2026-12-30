// 서버의 개요 탭. 상태 안내 → 지표 4칸 → 2x2(컨테이너가 꺼져 있으면 연결 정보가 그 자리로). 값을 읽지 않는 동안(metrics 꺼짐)은 지표가 "—"이고 고스트가 없다
import { LoaderCircle, Terminal } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Server, ServerSnapshot, ServerStatus } from '../../../../shared/models'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { Skeleton } from '../../components/ui/Skeleton'
import { StatusDot } from '../../components/ui/StatusDot'
import { recoverFocus } from '../../lib/focus'
import { clock, duration, uptime } from '../../lib/format'
import { useOnline } from '../../lib/online'
import { shownKind, statusLabel, terminalOffReason } from '../../lib/status'
import { unreadText } from '../../lib/unread'
import { useData } from '../../stores/data'
import { ServerChecks } from '../checks/ServerChecks'
import { features } from '../../api'
import { settledStatus } from '../../stores/statusWatch'
import { openMonitoring, openTab } from '../../stores/ui'
import { ServerStatusBox } from './ServerStatusBox'
import { Metrics, MetricsGhost } from './Metrics'
import { AttemptsCard, ConnectionCard, ContainersCard, DiskCard, GhostCard, PortsCard } from './Panels'
import { useOverview } from './useOverview'
import { minuteMs, secondMs } from '../../../../shared/config/time'

const SOURCES = { manual: '직접 입력', 'ssh-config': 'ssh config', tailscale: 'Tailscale' }
const NONE: never[] = []
const PANELS = 'grid grid-cols-1 gap-3 @[40rem]:grid-cols-2'

export function Overview({ server }: { server: Server }) {
  const status = useData((s) => s.statuses[server.id]) ?? ({ kind: 'checking' } as ServerStatus)
  const overview = useOverview(server.id)
  const checking = status.kind === 'checking'
  // 다시 확인하는 동안에는 보이던 화면 그대로 둔다
  const shown: ServerStatus = checking ? (settledStatus(server.id) ?? status) : status
  const snapshot = features.metrics ? (overview?.snapshot ?? null) : null
  const loading = features.metrics && (!overview || (!snapshot && (shown.kind === 'connected' || shown.kind === 'checking')))
  const stale = shown.kind !== 'connected' && shown.kind !== 'checking'
  const keyChanged = status.kind === 'key-changed' || shown.kind === 'key-changed'
  // 연결은 됐는데 값을 못 읽는 까닭. 지표의 "—"가 스크롤 없이 설명되게 그 위에 둔다
  const unread = features.metrics && status.kind === 'connected' ? overview?.unread : undefined

  return (
    <div className="@container flex flex-col gap-4 p-7">
      <Head server={server} status={status.kind} snapshot={snapshot} stale={stale} loading={loading} />

      <ServerStatusBox server={server} status={shown} checking={checking} />

      <ServerChecks key={server.id} checks={overview && (overview.checks ?? NONE)} onOpen={(check) => openMonitoring(server.id, check.kind)} />

      {unread && (
        <p role="status" className="text-small text-warning">
          {unreadText(unread)}
        </p>
      )}

      {loading ? (
        <>
          <MetricsGhost />
          <div className={PANELS}>
            <GhostCard title="디스크" rows={2} />
            <GhostCard title="열린 포트" rows={4} />
            {features.containers && <GhostCard title="컨테이너" rows={4} />}
            <ConnectionCard server={server} keyChanged={keyChanged} />
          </div>
          {!unread && <Reading />}
        </>
      ) : (
        <>
          <Metrics
            serverId={server.id}
            snapshot={snapshot}
            history={features.metrics ? (overview?.lastHour ?? []) : []}
            // 읽지 않는 값은 "모름"이다. 그래프 자리도 비운다
            status={!features.metrics ? 'unknown' : shown.kind === 'checking' ? 'connected' : shown.kind}
          />
          <div className={PANELS}>
            {snapshot && <DiskCard snapshot={snapshot} stale={stale} />}
            {snapshot && <PortsCard serverId={server.id} snapshot={snapshot} stale={stale} />}
            {features.metrics && shown.kind === 'unreachable' ? (
              <AttemptsCard attempts={overview?.attempts ?? []} />
            ) : (
              features.containers && snapshot && <ContainersCard server={server} snapshot={snapshot} stale={stale} />
            )}
            <ConnectionCard server={server} keyChanged={keyChanged} />
          </div>
          {features.metrics && status.kind === 'connected' && !unread && <Refreshing />}
        </>
      )}
    </div>
  )
}

function Head({
  server,
  status,
  snapshot,
  stale,
  loading
}: {
  server: Server
  status: ServerStatus['kind']
  snapshot: ServerSnapshot | null
  stale: boolean
  loading: boolean
}) {
  const online = useOnline()
  const badge = shownKind(status, online)
  const label = useData((s) => statusLabel(badge, s.statuses[server.id]))
  const group = useData((s) => s.groups.find((g) => g.id === server.groupId)?.name ?? '')
  const tone =
    badge === 'connected'
      ? 'success'
      : badge === 'auth-failed' || badge === 'trust-needed' || badge === 'input-needed'
        ? 'warning'
        : badge === 'key-changed'
          ? 'danger'
          : undefined
  const origin = [`${group} 그룹`, SOURCES[server.source]]
  if (server.source !== 'tailscale' && server.viaTailscale) origin.push('Tailscale로 연결')
  const info = useData((s) => s.infos[server.id])
  const now = useNow(minuteMs)
  const facts = snapshot && !loading ? snapshot.facts : null
  // 값을 읽지 않으면 연결할 때 읽은 것만. 업타임은 연결돼 있는 동안만 맞다
  const known =
    !facts && info && !loading
      ? [info.os, info.arch, status === 'connected' && info.bootedAt !== undefined ? uptime(info.bootedAt, Math.max(now, info.bootedAt)) : '']
      : []
  const parts = facts
    ? [
        ...origin,
        facts.os,
        facts.arch,
        facts.cores === undefined ? '' : `${facts.cores}코어`,
        stale ? `${clock(snapshot!.readAt)}에 읽은 값이에요` : facts.bootedAt === undefined ? '' : `업타임 ${duration(snapshot!.readAt - facts.bootedAt)}`
      ].filter(Boolean)
    : [...origin, ...known.filter(Boolean)]
  const line = parts.join(' · ')

  return (
    <header className="flex flex-col gap-2">
      {/* 자리가 모자라면 배지와 버튼이 아랫줄로 간다. 이름은 혼자서도 넘칠 때만 줄인다 */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <h1 title={server.name} className="max-w-full min-w-0 truncate text-title">
          {server.name}
        </h1>
        <Badge
          tone={tone}
          icon={
            badge === 'checking' && online ? (
              <LoaderCircle aria-hidden="true" className="size-3 text-accent-ink motion-safe:animate-spin" />
            ) : tone ? undefined : (
              <StatusDot status={badge} label={label} decorative />
            )
          }
        >
          {label}
        </Badge>
        <div className="ml-auto">
          <OffReason reason={terminalOffReason(status)}>
            <Button
              // 켤 수 없는 동안에는 상태 상자의 버튼이 주 버튼이다
              variant={features.terminal && status === 'connected' ? 'primary' : 'secondary'}
              icon={<Terminal />}
              onClick={() => {
                openTab(server.id, 'terminal')
                recoverFocus()
              }}
            >
              터미널 열기
            </Button>
          </OffReason>
        </div>
      </div>
      <p title={line} className="flex min-w-0 items-center gap-1.5 text-body text-ink-muted">
        <span className="min-w-0 break-keep">{line}</span>
        {loading && (
          <>
            ·<Skeleton className="h-2.5 w-37" />
          </>
        )}
      </p>
    </header>
  )
}

/** 떠 있는 동안 ms마다 바뀌는 지금 시각 */
function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(timer)
  }, [ms])
  return now
}

/** 처음 읽는 동안. 연결 확인 시간 제한이 지나면 오래 걸린다고 알린다 */
function Reading() {
  const seconds = useData((s) => s.settings?.servers.checkTimeoutSec ?? 10)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    const timer = window.setTimeout(() => setSlow(true), seconds * secondMs)
    return () => window.clearTimeout(timer)
  }, [seconds])
  return (
    <p role="status" className="flex items-center gap-2 text-small text-ink-muted">
      <LoaderCircle aria-hidden="true" className="size-3.5 flex-none text-accent-ink motion-safe:animate-spin" />
      {slow ? '평소보다 오래 걸려요' : '서버 정보를 읽는 중이에요'}
    </p>
  )
}

function Refreshing() {
  const seconds = useData((s) => s.settings?.monitoring.watchingSec)
  return (
    <p className="flex items-center gap-2 text-small text-ink-muted">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
      {seconds}초마다 갱신 중
    </p>
  )
}

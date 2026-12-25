// 서버의 개요 탭. 어느 상태든 구성은 같다: 상태 안내 → 지표 4칸 → 2x2
import { LoaderCircle, Terminal } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Server, ServerSnapshot, ServerStatus } from '../../../../shared/models'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { Skeleton } from '../../components/ui/Skeleton'
import { StatusDot } from '../../components/ui/StatusDot'
import { recoverFocus } from '../../lib/focus'
import { clock, duration } from '../../lib/format'
import { statusText, terminalOffReason } from '../../lib/status'
import { useData } from '../../stores/data'
import { features } from '../../api'
import { settledStatus } from '../../stores/statusWatch'
import { openTab } from '../../stores/ui'
import { ServerCheckBox } from '../check/ServerCheckBox'
import { Metrics, MetricsGhost } from './Metrics'
import { AttemptsCard, ConnectionCard, ContainersCard, DiskCard, GhostCard, PortsCard } from './Panels'
import { AuthFailedNotice, KeyChangedNotice, UnreachableNotice } from './StatusNotice'
import { useOverview } from './useOverview'
import { secondMs } from '../../../../shared/config/time'

const SOURCES = { manual: '직접 입력', 'ssh-config': 'ssh config', tailscale: 'Tailscale' }
const PANELS = 'grid grid-cols-1 gap-3 @[40rem]:grid-cols-2'

export function Overview({ server }: { server: Server }) {
  const status = useData((s) => s.statuses[server.id]) ?? ({ kind: 'checking' } as ServerStatus)
  const overview = useOverview(server.id)
  const checking = status.kind === 'checking'
  // 다시 확인하는 동안에는 보이던 화면 그대로 둔다
  // 상태를 아직 읽지 않으면 지표와 안내는 "모름"이고, 연결 확인 상자가 대신 말한다
  const live = features.serverStatus
  const shown: ServerStatus = !live ? { kind: 'unknown' } : checking ? (settledStatus(server.id) ?? status) : status
  const snapshot = overview?.snapshot ?? null
  const loading = !overview || (!snapshot && (shown.kind === 'connected' || shown.kind === 'checking'))
  const stale = shown.kind !== 'connected' && shown.kind !== 'checking'
  const keyChanged = status.kind === 'key-changed' || shown.kind === 'key-changed'

  return (
    <div className="@container flex flex-col gap-4 p-7">
      <Head server={server} status={status.kind} snapshot={snapshot} stale={stale} loading={loading} />

      {!live && features.connectionCheck && <ServerCheckBox server={server} status={status} />}
      {shown.kind === 'key-changed' && <KeyChangedNotice server={server} checking={checking} />}
      {shown.kind === 'unreachable' && <UnreachableNotice server={server} status={shown} checking={checking} />}
      {shown.kind === 'auth-failed' && <AuthFailedNotice server={server} status={shown} checking={checking} />}

      {loading ? (
        <>
          <MetricsGhost />
          <div className={PANELS}>
            <GhostCard title="디스크" rows={2} />
            <GhostCard title="열린 포트" rows={4} />
            <GhostCard title="컨테이너" rows={4} />
            <ConnectionCard server={server} keyChanged={keyChanged} />
          </div>
          <Reading />
        </>
      ) : (
        <>
          <Metrics
            serverId={server.id}
            snapshot={snapshot}
            history={overview.lastHour}
            status={shown.kind === 'checking' ? 'connected' : shown.kind}
          />
          <div className={PANELS}>
            {snapshot && <DiskCard snapshot={snapshot} stale={stale} />}
            {snapshot && <PortsCard snapshot={snapshot} stale={stale} />}
            {shown.kind === 'unreachable' ? (
              <AttemptsCard attempts={overview.attempts} />
            ) : (
              snapshot && <ContainersCard server={server} snapshot={snapshot} stale={stale} />
            )}
            <ConnectionCard server={server} keyChanged={keyChanged} />
          </div>
          {status.kind === 'connected' && <Refreshing />}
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
  const group = useData((s) => s.groups.find((g) => g.id === server.groupId)?.name ?? '')
  const tone =
    status === 'connected' || status === 'verified'
      ? 'success'
      : status === 'auth-failed' || status === 'trust-needed' || status === 'input-needed'
        ? 'warning'
        : status === 'key-changed'
          ? 'danger'
          : undefined
  const origin = [`${group} 그룹`, SOURCES[server.source]]
  if (server.source !== 'tailscale' && server.viaTailscale) origin.push('Tailscale로 연결')
  const facts = snapshot && !loading ? snapshot.facts : null
  const parts = facts
    ? [
        ...origin,
        facts.os,
        facts.arch,
        `${facts.cores}코어`,
        stale ? `${clock(snapshot!.readAt)}에 읽은 값이에요` : `업타임 ${duration(snapshot!.readAt - facts.bootedAt)}`
      ]
    : origin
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
            status === 'checking' ? (
              <LoaderCircle aria-hidden="true" className="size-3 text-accent-ink motion-safe:animate-spin" />
            ) : tone ? undefined : (
              <StatusDot status={status} label={statusText[status]} decorative />
            )
          }
        >
          {statusText[status]}
        </Badge>
        <div className="ml-auto">
          <OffReason reason={features.serverStatus ? terminalOffReason(status) : '아직 할 수 없어요'}>
            <Button
              // 켤 수 없는 동안에는 연결 확인 상자의 버튼이 주 버튼이다
              variant={features.serverStatus ? 'primary' : 'secondary'}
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

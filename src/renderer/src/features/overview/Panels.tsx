// 지표 아래 2x2: 디스크, 열린 포트, 컨테이너(응답 없으면 연결 기록), 연결 정보
import { openEdit } from '../edit-server/store'
import { PenLine } from 'lucide-react'
import { formatAddress } from '../../lib/address'
import { useState, type ReactNode } from 'react'
import { agentLabel } from '../../../../shared/rules/agentName'
import type { ContainersView } from '../../../../shared/models/containers'
import type { ConnectionAttempt, DiskUsage, OpenPort, Server, ServerSnapshot } from '../../../../shared/models'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { cx } from '../../components/ui/cx'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { UsageBar } from '../../components/ui/UsageBar'
import { clock, monthDay, percentOf, sameDay, size } from '../../lib/format'
import { useOnline } from '../../lib/online'
import { useData } from '../../stores/data'
import { recoverFocus } from '../../lib/focus'
import { askPorts } from '../sudo/ask'
import { Dot, Name, State } from '../containers/parts'
import { noticeOf, problemsFirst, runningCount } from '../containers/rules'
import { openContainer, openContainerList } from '../containers/store'
import { portsFoldRows } from '../../config/lists'
import { inodeNoteOver } from '../../config/metrics'

function Folded<T>({ items, label, children }: { items: T[]; label: string; children: (item: T) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <ul aria-label={label} className="flex flex-col gap-2">
        {(open ? items : items.slice(0, portsFoldRows)).map(children)}
      </ul>
      {items.length > portsFoldRows && (
        <Button variant="ghost" size="sm" className="mt-2 -ml-2.5" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '접기' : `${items.length - portsFoldRows}개 더 보기`}
        </Button>
      )}
    </>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-body text-ink-secondary">{children}</p>

/** 읽지 않은 것. "없어요"와 다르다 */
const Unread = () => <Empty>아직 읽지 않았어요</Empty>

/** "/" 먼저, 나머지는 이름순 */
const rootFirst = (a: DiskUsage, b: DiskUsage): number => Number(b.mount === '/') - Number(a.mount === '/') || a.mount.localeCompare(b.mount)

export function DiskCard({ snapshot, stale }: { snapshot: ServerSnapshot; stale: boolean }) {
  const { disks, disksFailed } = snapshot
  if (!disks)
    return (
      <Card title="디스크">
        {disksFailed ? <Empty>디스크를 읽지 못했어요</Empty> : <Unread />}
      </Card>
    )
  const old = stale || disksFailed
  if (disks.length === 0)
    return (
      <Card title="디스크" sub={old ? '마지막 값' : undefined}>
        <Empty>디스크를 찾지 못했어요</Empty>
      </Card>
    )
  return (
    <Card title="디스크" sub={old ? '마지막 값' : `마운트 ${disks.length}개`}>
      <Folded items={[...disks].sort(rootFirst)} label="마운트">
        {(disk) => {
          const percent = percentOf(disk.used, disk.total)
          const inodes = disk.inodes ? percentOf(disk.inodes.used, disk.inodes.total) : 0
          return (
            <li key={disk.mount}>
              <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
                <code title={disk.mount} className="max-w-full min-w-0 truncate text-code">
                  {disk.mount}
                </code>
                <span className="ml-auto text-right text-body text-ink-secondary tabular-nums">
                  <span className="whitespace-nowrap">{size(disk.used)} /</span>{' '}
                  <span className="whitespace-nowrap">
                    {size(disk.total)} · <b className="text-ink">{percent}%</b>
                  </span>
                </span>
              </p>
              <UsageBar label={`${disk.mount} 사용률`} percent={percent} stale={old} />
              {inodes > inodeNoteOver && <p className={cx('mt-1 text-small', old ? 'text-ink-muted' : 'text-warning')}>파일 개수 한도 {inodes}%</p>}
            </li>
          )
        }}
      </Folded>
      {old && <p className="mt-2 text-small text-ink-muted">{clock(snapshot.disksAt ?? snapshot.readAt)}에 읽은 값이에요</p>}
    </Card>
  )
}

/** 주소가 어디에서 접속할 수 있는 것인지. 그 밖의 주소는 주소만 */
const reachOf = (address: string): string | undefined =>
  ['0.0.0.0', '::', '*'].includes(address)
    ? '다른 컴퓨터에서도 접속할 수 있는 주소예요(방화벽이 막을 수 있어요)'
    : /^(127\.|::1$|::ffff:127\.)/.test(address)
      ? '이 서버 안에서만 접속할 수 있어요'
      : undefined

function PortRow({ port }: { port: OpenPort }) {
  const name = port.docker ? 'Docker 컨테이너' : (port.process ?? '알 수 없음')
  const { unit, user } = port
  // 유닛은 이름만으로 무엇인지 모를 때(python3)를 위한 것. 서로 품으면 말풍선에만
  const beside = unit && !unit.toLowerCase().includes(name.toLowerCase()) && !name.toLowerCase().includes(unit.toLowerCase())
  const account = !port.process && user
  // 말풍선에는 계정을 늘 넣는다. 이름은 프로그램이 정하지만 계정은 서버의 커널이 정한다
  const full = [name, unit === name ? undefined : unit, user && `계정 ${user}`].filter(Boolean).join(' · ')
  const [first = ''] = port.addresses
  const where = [port.addresses.join(', '), reachOf(first)].filter(Boolean).join(' · ')
  return (
    <li className="flex items-baseline gap-3">
      <code className="w-14 flex-none text-code">{port.port}</code>
      <Tip text={full}>
        <span tabIndex={0} className="min-w-0 flex-1 truncate text-body">
          <span className={cx(!port.process && 'text-ink-muted')}>{name}</span>
          {beside && <span className="text-ink-muted"> · {unit}</span>}
          {account && <span className="text-ink-muted"> · {account}</span>}
        </span>
      </Tip>
      <Tip text={where}>
        <code tabIndex={0} className="max-w-[45%] min-w-0 flex-none truncate text-code text-ink-muted">
          {first}
        </code>
      </Tip>
    </li>
  )
}

export function PortsCard({ serverId, snapshot, stale }: { serverId: string; snapshot: ServerSnapshot; stale: boolean }) {
  const { ports, portsFailed, portsCapped, portNames } = snapshot
  const [busy, setBusy] = useState(false)
  if (!ports)
    return (
      <Card title="열린 포트">
        {portsFailed ? <Empty>포트를 읽지 못했어요</Empty> : <Unread />}
      </Card>
    )
  const old = stale || portsFailed
  return (
    <Card
      title="열린 포트"
      sub={old ? '마지막 값' : `${ports.length}개${portsCapped ? ' 넘게' : ''}`}
      action={
        portNames === 'ask' && !stale ? (
          <Button
            size="sm"
            aria-busy={busy}
            aria-disabled={busy || undefined}
            // 읽는 동안에는 눌린 채
            className={busy ? 'bg-surface-hover' : undefined}
            onClick={() => {
              if (busy) return
              setBusy(true)
              void askPorts(serverId).finally(() => {
                setBusy(false)
                // 이름을 다 알면 버튼이 사라진다
                recoverFocus()
              })
            }}
          >
            이름 보기
          </Button>
        ) : undefined
      }
    >
      {ports.length === 0 ? (
        <Empty>열린 포트가 없어요</Empty>
      ) : (
        <Folded items={ports} label="열린 포트">
          {(port) => <PortRow key={`${port.port}:${port.process}:${port.unit}:${port.user}:${port.addresses[0]}`} port={port} />}
        </Folded>
      )}
      {old && snapshot.portsAt !== undefined && <p className="mt-2 text-small text-ink-muted">{clock(snapshot.portsAt)}에 읽은 값이에요</p>}
    </Card>
  )
}

/** 문제가 있는 것 먼저. 한 줄을 누르면 컨테이너 탭이 그것을 고른 채 열린다 */
export function ContainersCard({ server, view, stale: offline }: { server: Server; view: ContainersView | undefined; stale: boolean }) {
  const containers = view?.containers
  const problem = view?.problem
  const readAt = view?.readAt ?? 0
  const mac = /^mac/i.test(useData((s) => s.infos[server.id]?.os) ?? '')
  const open = (): void => openContainerList(server.id)
  if (!containers)
    return (
      <Card title="컨테이너" onOpen={open} openLabel="컨테이너 목록 열기">
        {!problem ? (
          <Unread />
        ) : problem.state === 'denied' && problem.sudo === 'password' ? (
          <>
            <Empty>{noticeOf(problem, server, mac).title}</Empty>
            <Button size="sm" className="mt-2" onClick={() => openContainer(server.id)}>
              컨테이너 열기
            </Button>
          </>
        ) : (
          <Empty>{noticeOf(problem, server, mac).title}</Empty>
        )}
      </Card>
    )
  // 목록이 있는데 지금은 못 읽는다
  const stale = offline || Boolean(problem)
  const sub = stale ? '마지막 값' : containers.length > 0 ? `실행 ${runningCount(containers)} / ${containers.length}` : undefined
  return (
    <Card title="컨테이너" sub={sub} onOpen={open} openLabel={sub ? `컨테이너 목록 열기, ${sub}` : '컨테이너 목록 열기'}>
      {containers.length === 0 ? (
        <Empty>컨테이너가 없어요</Empty>
      ) : (
        <Folded items={problemsFirst(containers)} label="컨테이너">
          {(container) => (
            <li key={container.id}>
              <button type="button" onClick={() => openContainer(server.id, { id: container.id, name: container.name })} className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-sm text-left -outline-offset-2 hover:bg-surface-hover">
                <Dot container={container} stale={stale} busy={view?.busy?.[container.id]} />
                <Name container={container} className={cx('flex-1 text-body', stale && 'text-ink-secondary')} />
                <State container={container} now={readAt} stale={stale} busy={view?.busy?.[container.id]} className="max-w-[60%] text-small tabular-nums" />
              </button>
            </li>
          )}
        </Folded>
      )}
      {stale && view.readAt !== undefined && <p className="mt-2 text-small text-ink-muted">{clock(view.readAt)}에 읽은 값이에요</p>}
    </Card>
  )
}

export function AttemptsCard({ attempts }: { attempts: ConnectionAttempt[] }) {
  return (
    <Card title="연결 기록">
      {attempts.length === 0 ? (
        <Empty>아직 기록이 없어요</Empty>
      ) : (
        <Folded items={attempts} label="연결 기록">
          {(attempt) => {
            const [head, ...rest] = attempt.text.split(' · ')
            return (
              <li key={attempt.at} className="flex gap-3 text-body">
                <span className="w-18 flex-none text-ink-muted tabular-nums">{clock(attempt.at)}</span>
                <span className="min-w-0 flex-1">
                  {head}
                  {rest.length > 0 && <span className="text-ink-muted"> · {rest.join(' · ')}</span>}
                  {attempt.count > 1 && (
                    <Tip text={`${clock(attempt.since)}부터 ${attempt.count}번`}>
                      <span tabIndex={0} className="ml-1.5 whitespace-nowrap text-ink-muted tabular-nums">
                        ×{attempt.count}
                      </span>
                    </Tip>
                  )}
                </span>
              </li>
            )
          }}
        </Folded>
      )}
    </Card>
  )
}

export function ConnectionCard({ server, keyChanged }: { server: Server; keyChanged?: boolean }) {
  const keyName = useData((s) => {
    const { auth } = server
    return auth.kind === 'key' ? s.keys.find((k) => k.id === auth.keyId)?.name : undefined
  })
  const auth =
    server.auth.kind === 'key'
      ? `키 파일 · ${keyName ?? ''}`
      : server.auth.kind === 'agent'
        ? agentLabel(server.auth)
        : server.auth.kind === 'password'
          ? `비밀번호 · ${server.auth.saved ? '저장됨' : '연결할 때 물어요'}`
          : 'Tailscale SSH'
  const trusted = server.hostKey
  const status = useData((s) => s.statuses[server.id])
  const info = useData((s) => s.infos[server.id])
  const hostname = info?.hostname
  const connected = status?.kind === 'connected' ? status : undefined
  const online = useOnline()
  const tailscaleName = server.viaTailscale && !/^[\d.]+$|:/.test(server.host)
  const address = formatAddress(server.host, server.port)
  const rows: [string, ReactNode][] = [
    [
      '주소',
      <span className="flex min-w-0 items-baseline gap-1.5">
        <code title={address} className="min-w-0 truncate text-code">
          {address}
        </code>
        {tailscaleName && <span className="flex-none text-small text-ink-muted">Tailscale 이름</span>}
      </span>
    ],
    [
      '사용자',
      <code title={server.user} className="block truncate text-code">
        {server.user}
      </code>
    ],
    [
      '인증',
      <>
        <span className="block truncate">{auth}</span>
        {connected?.notes?.map((note) => (
          <span key={note} className="block text-small whitespace-normal text-warning">
            {note}
          </span>
        ))}
      </>
    ],
    [
      '호스트 키',
      keyChanged
        ? '연결을 막았어요'
        : trusted
          ? `${trusted.type} · ${sameDay(trusted.trustedAt, Date.now()) ? '오늘' : monthDay(trusted.trustedAt)} 확인함`
        : '아직 확인하지 않음'
    ]
  ]
  if (hostname) rows.push(['hostname', <code title={hostname} className="block truncate text-code">{hostname}</code>])
  // 내 네트워크가 끊긴 동안 머리와 목록은 "확인 중"이다
  if (connected && online) rows.push(['상태', `${clock(connected.since)}부터 연결됨`])
  if (connected && !info) rows.push(['서버 정보', <span className="whitespace-normal">서버 정보는 읽지 못했어요</span>])
  return (
    <Card
      title="연결 정보"
      action={
        <Button size="sm" icon={<PenLine />} onClick={() => openEdit(server.id)}>
          편집
        </Button>
      }
    >
      <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-2 text-body">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-ink-muted">{name}</dt>
            <dd className="min-w-0 truncate">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

export function GhostCard({ title, rows }: { title: string; rows: number }) {
  return (
    <Card title={title}>
      <div className="flex flex-col gap-2">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} className="flex h-5 items-center justify-between">
            <Skeleton className={cx('h-2.5', i % 2 ? 'w-24' : 'w-18')} />
            <Skeleton className="h-2.5 w-10" />
          </span>
        ))}
      </div>
    </Card>
  )
}

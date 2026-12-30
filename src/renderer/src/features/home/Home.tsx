// 서버가 없으면 시작 화면, 있으면 모든 서버를 카드나 표로. 나머지 홈의 모습은 아직 정하지 않았다
import { File, Info, PenLine } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { ImportHost, Result, SshConfigList, TailscaleList } from '../../../../shared/models'
import { api, features } from '../../api'
import { cx } from '../../components/ui/cx'
import { OffReason } from '../../components/ui/OffReason'
import { TailscaleIcon } from '../../components/ui/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { LogoTile } from '../../layout/Logo'
import { osText } from '../../lib/osText'
import { fail } from '../../../../shared/rules/serverRules'
import { changeSettings, useData } from '../../stores/data'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { ServerCards } from './ServerCards'
import { ServerTable } from './ServerTable'
import { openAddServer, type AddMethod } from '../../stores/ui'
import { importRows } from '../add-server/importRows'
import { deviceRows } from '../add-server/tailscaleRows'
import { useTailscale } from '../add-server/useTailscale'

/** 시작 화면 카드에 짧게 */
const TAILSCALE_STATE: Record<Exclude<TailscaleList['state'], 'on'>, string> = {
  off: '꺼짐',
  'logged-out': '로그인이 필요해요',
  'not-installed': '설치되지 않았어요',
  unreadable: '읽지 못했어요'
}

export function Home() {
  const loaded = useData((s) => s.loaded)
  const empty = useData((s) => s.servers.length === 0)
  if (loaded && empty) return <AddStart />
  return (
    <div aria-label="홈" className="min-h-full p-7">
      {loaded && (
        <>
          <h1 className="sr-only">홈</h1>
          <AllServers />
        </>
      )}
    </div>
  )
}

const VIEWS = [
  { value: 'cards', label: '카드' },
  { value: 'table', label: '표' }
] as const

/** 모든 서버를 카드나 표로. 고른 것은 설정에 남는다 */
function AllServers() {
  const count = useData((s) => s.servers.length)
  const view = useData((s) => s.settings?.general.homeView)
  // 설정을 읽기 전에 한쪽을 그렸다 바꾸지 않는다
  if (!view) return null
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body font-bold">
          모든 서버<span className="ml-1.5 text-small font-normal text-ink-muted">{count}대</span>
        </h2>
        <SegmentedControl label="보는 방식" value={view} onValueChange={(homeView) => changeSettings(() => ({ general: { homeView } }))} options={[...VIEWS]} />
      </div>
      {view === 'cards' ? <ServerCards /> : <ServerTable />}
    </section>
  )
}

function AddStart() {
  /** undefined는 읽는 중 */
  const [read, setRead] = useState<Result<SshConfigList> | undefined>(undefined)
  const [tailscale, setTailscale] = useState<TailscaleList | null>(null)
  // 켜지고 꺼지면 다시 읽는다. 간격을 두고 읽지는 않는다
  useTailscale(setTailscale, { enabled: features.tailscale })

  useEffect(() => {
    let alive = true
    if (features.sshConfig) {
      void api.importFrom
        .sshConfig()
        .catch(() => fail('unreadable', '~/.ssh/config를 읽지 못했어요'))
        .then((result) => {
          if (alive) setRead(result)
        })
    }
    return () => {
      alive = false
    }
  }, [])

  // 추가할 수 있는 기기만 센다
  const devices = tailscale?.state === 'on' ? deviceRows(tailscale.devices, []).filter((row) => row.state === 'addable').length : 0
  // 서버가 없을 때의 화면이라 "이미 추가됨"은 없다
  const addable = read?.ok ? importRows(read.value.hosts, []).filter((row) => row.state === 'addable').length : 0
  // 강조는 한 장에만. 켜진 것을 다 읽기 전에는 어느 것도 강조하지 않는다
  const loading = (features.sshConfig && !read) || (features.tailscale && !tailscale)
  const best: AddMethod | null = loading ? null : addable ? 'ssh' : devices ? 'tailscale' : 'manual'

  return (
    <div aria-label="홈" className="flex min-h-full items-center justify-center px-8 py-10">
      <div className="flex w-full max-w-205 flex-col gap-7">
        <div className="flex flex-col items-start gap-2">
          <LogoTile />
          <h1 className="mt-2 text-title">첫 서버를 추가해 볼까요?</h1>
          <p className="text-heading font-normal text-ink-secondary">
            {features.sshConfig || features.tailscale
              ? '이 컴퓨터에서 찾은 정보로 바로 가져올 수도 있어요.'
              : '주소와 로그인 방법을 직접 넣어서 시작해요.'}
          </p>
        </div>
        <div className="flex flex-wrap items-stretch gap-3">
          <Card
            method="ssh"
            best={best}
            disabled={!features.sshConfig}
            icon={<File />}
            title="ssh config에서 가져오기"
            description={
              <>
                <code className="text-code">~/.ssh/config</code>에 적어둔 서버를 골라서 한 번에 추가해요. 키와 사용자도 그대로 가져와요.
              </>
            }
          >
            {!features.sshConfig ? (
              <span className="text-ink-muted">아직 가져올 수 없어요</span>
            ) : !read ? (
              <Skeleton className="h-4 w-24" />
            ) : addable ? (
              `${addable}대를 찾았어요`
            ) : (
              <span className="text-ink-muted">{nothingFound(read)}</span>
            )}
          </Card>
          <Card
            method="tailscale"
            best={best}
            disabled={!features.tailscale}
            icon={<TailscaleIcon />}
            title="Tailscale"
            description="tailnet에 있는 기기 목록에서 골라요. Tailscale SSH를 켠 기기는 키 없이 연결돼요."
          >
            {!features.tailscale ? (
              <span className="text-ink-muted">아직 가져올 수 없어요</span>
            ) : !tailscale ? (
              <Skeleton className="h-4 w-24" />
            ) : tailscale.state === 'on' ? (
              devices ? `기기 ${devices}대` : <span className="text-ink-muted">추가할 수 있는 기기가 없어요</span>
            ) : (
              <span className="text-ink-muted">{TAILSCALE_STATE[tailscale.state]}</span>
            )}
          </Card>
          <Card
            method="manual"
            best={best}
            icon={<PenLine />}
            title="직접 입력"
            description="IP나 주소, 포트, 사용자, 인증 방식을 직접 넣어요."
          />
        </div>
        <p className="flex items-center gap-2 text-small text-ink-muted">
          <Info aria-hidden="true" className="size-3.5 flex-none" />
          서버에는 아무것도 설치하지 않아요. {osText.secretsNote}
        </p>
      </div>
    </div>
  )
}

/** 가져올 것이 없는 까닭 */
function nothingFound(read: Result<{ hosts: ImportHost[] }>): string {
  if (!read.ok) return read.code === 'not-found' ? '~/.ssh/config 파일이 없어요' : '~/.ssh/config를 읽지 못했어요'
  return read.value.hosts.length ? '지금 추가할 수 있는 서버가 없어요' : 'config에 적어 둔 서버가 없어요'
}

function Card({
  method,
  best,
  icon,
  title,
  description,
  disabled,
  children
}: {
  disabled?: boolean
  method: AddMethod
  best: AddMethod | null
  icon: ReactNode
  title: string
  description: ReactNode
  children?: ReactNode
}) {
  const highlight = best === method
  return (
    <OffReason reason={disabled ? '아직 가져올 수 없어요' : undefined}>
      <button
        type="button"
        onClick={() => openAddServer(null, method)}
        className={cx(
          'flex min-w-0 flex-1 basis-55 cursor-pointer flex-col items-start gap-2.5 rounded-lg border bg-surface p-5 text-left enabled:not-aria-disabled:hover:bg-surface-hover',
          highlight ? 'border-accent' : 'border-line'
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'flex size-9 flex-none items-center justify-center rounded-md [&_svg]:size-4.5',
            highlight ? 'bg-accent-soft text-accent-ink' : 'bg-surface-hover text-ink-secondary'
          )}
        >
          {icon}
        </span>
        <span className="text-heading">{title}</span>
        <span className="text-body text-ink-secondary">{description}</span>
        {children && <span className="mt-auto flex min-h-5 items-center pt-1.5 text-small text-accent-ink">{children}</span>}
      </button>
    </OffReason>
  )
}

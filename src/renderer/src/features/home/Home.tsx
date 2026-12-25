// 홈 화면 방식은 아직 정하지 않았다. 서버가 없을 때만 시작 화면을 보여준다
import { File, Info, PenLine } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { SshConfigHost, TailscaleState } from '../../../../shared/models'
import { api, features } from '../../api'
import { cx } from '../../components/ui/cx'
import { EmptyState } from '../../components/ui/EmptyState'
import { OffReason } from '../../components/ui/OffReason'
import { TailscaleIcon } from '../../components/ui/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { LogoTile } from '../../layout/Logo'
import { osText } from '../../lib/osText'
import { useData } from '../../stores/data'
import { openAddServer, type AddMethod } from '../../stores/ui'

export function Home() {
  const loaded = useData((s) => s.loaded)
  const empty = useData((s) => s.servers.length === 0)
  if (loaded && empty) return <AddStart />
  return (
    <div aria-label="홈" className="flex min-h-full items-center justify-center">
      {loaded && <EmptyState title="왼쪽 목록에서 서버를 골라주세요" />}
    </div>
  )
}

function AddStart() {
  /** undefined는 읽는 중, null은 파일이 없음 */
  const [found, setFound] = useState<SshConfigHost[] | null | undefined>(undefined)
  const [tailscale, setTailscale] = useState<TailscaleState | null>(null)

  useEffect(() => {
    let alive = true
    if (features.sshConfig) {
      void api.importFrom.sshConfig().then((result) => {
        if (alive) setFound(result.ok ? result.value : null)
      })
    }
    const stop = features.tailscale ? api.importFrom.tailscale(setTailscale) : () => {}
    return () => {
      alive = false
      stop()
    }
  }, [])

  const devices = tailscale?.running ? tailscale.devices.filter((d) => !d.mobile).length : 0
  // 강조는 한 장에만. 다 읽기 전에는 어느 것도 강조하지 않는다
  const best: AddMethod | null = !features.sshConfig && !features.tailscale
    ? 'manual'
    : found === undefined || !tailscale ? null : found?.some((h) => h.selectable === 'yes') ? 'ssh' : devices ? 'tailscale' : 'manual'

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
            ) : found === undefined ? (
              <Skeleton className="h-4 w-24" />
            ) : found === null ? (
              <span className="text-ink-muted">ssh config를 찾지 못했어요</span>
            ) : (
              `${found.length}대를 찾았어요`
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
            ) : tailscale.running ? (
              `Tailscale 연결됨 · 기기 ${devices}대`
            ) : (
              <span className="text-ink-muted">Tailscale 꺼짐</span>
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

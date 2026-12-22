// 홈 화면 방식은 아직 정하지 않았다. 서버가 없을 때만 시작 화면을 보여준다
import { File, PenLine } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { SshConfigHost, TailscaleState } from '../../../../shared/models'
import { api } from '../../api'
import { cx } from '../../components/ui/cx'
import { TailscaleIcon } from '../../components/ui/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { LogoTile } from '../../layout/Logo'
import { useData } from '../../stores/data'
import { openAddServer, type AddMethod } from '../../stores/ui'

export function Home() {
  const empty = useData((s) => s.loaded && s.servers.length === 0)
  return empty ? <AddStart /> : <div aria-label="홈" />
}

function AddStart() {
  /** undefined는 읽는 중, null은 파일이 없음 */
  const [found, setFound] = useState<SshConfigHost[] | null | undefined>(undefined)
  const [tailscale, setTailscale] = useState<TailscaleState | null>(null)

  useEffect(() => {
    let alive = true
    void api.importFrom.sshConfig().then((result) => {
      if (alive) setFound(result.ok ? result.value : null)
    })
    const stop = api.importFrom.tailscale(setTailscale)
    return () => {
      alive = false
      stop()
    }
  }, [])

  const devices = tailscale?.running ? tailscale.devices.filter((d) => !d.mobile).length : 0
  // 강조는 한 장에만. 다 읽기 전에는 어느 것도 강조하지 않는다
  const best: AddMethod | null =
    found === undefined || !tailscale ? null : found?.some((h) => h.selectable === 'yes') ? 'ssh' : devices ? 'tailscale' : 'manual'

  return (
    <div aria-label="홈" className="flex min-h-full flex-col items-center justify-center gap-6 p-10">
      <LogoTile />
      <div className="text-center">
        <h1 className="text-title">첫 서버를 추가해 볼까요?</h1>
        <p className="text-body text-ink-muted">이 컴퓨터에서 찾은 정보로 바로 가져올 수도 있어요.</p>
      </div>
      <div className="flex w-full max-w-190 flex-wrap justify-center gap-3">
        <Card method="ssh" best={best} icon={<File />} title="ssh config에서 가져오기">
          {found === undefined ? (
            <Skeleton className="h-4 w-24" />
          ) : found === null ? (
            'ssh config를 찾지 못했어요'
          ) : (
            `${found.length}대를 찾았어요`
          )}
        </Card>
        <Card method="tailscale" best={best} icon={<TailscaleIcon />} title="Tailscale에서 가져오기">
          {!tailscale ? (
            <Skeleton className="h-4 w-24" />
          ) : tailscale.running ? (
            `Tailscale 연결됨 · 기기 ${devices}대`
          ) : (
            'Tailscale 꺼짐'
          )}
        </Card>
        <Card method="manual" best={best} icon={<PenLine />} title="직접 입력">
          주소, 사용자, 키를 넣어요
        </Card>
      </div>
      <p className="text-center text-small text-ink-muted">
        서버에는 아무것도 설치하지 않아요. 비밀번호와 키 암호는 macOS 키체인에만 저장해요.
      </p>
    </div>
  )
}

function Card({
  method,
  best,
  icon,
  title,
  children
}: {
  method: AddMethod
  best: AddMethod | null
  icon: ReactNode
  title: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={() => openAddServer(null, method)}
      className={cx(
        'flex min-w-0 flex-1 basis-48 cursor-pointer flex-col items-start gap-2 rounded-lg border bg-surface p-4 text-left hover:bg-surface-hover',
        best === method ? 'border-accent' : 'border-line'
      )}
    >
      <span aria-hidden="true" className="flex text-ink-secondary [&_svg]:size-5">
        {icon}
      </span>
      <span className="text-body-strong">{title}</span>
      <span className="flex min-h-5 items-center text-small text-ink-muted">{children}</span>
    </button>
  )
}

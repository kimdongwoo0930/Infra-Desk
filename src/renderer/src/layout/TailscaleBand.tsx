// 내 Mac의 Tailscale이 꺼졌을 때 상단 바 아래의 띠
import { TailscaleIcon } from '../components/ui/icons'
import { Button } from '../components/ui/Button'
import { useData } from '../stores/data'
import { tailscaleBandNames } from '../config/lists'

export function TailscaleBand() {
  const servers = useData((s) => s.servers)
  const statuses = useData((s) => s.statuses)
  // 다시 확인하는 중인 서버는 뺀다
  const off = servers.filter((s) => statuses[s.id]?.kind === 'tailscale-off')
  if (off.length === 0) return null

  const names = off.slice(0, tailscaleBandNames).map((s) => s.name).join(', ')
  const rest = off.length > tailscaleBandNames ? ` 외 ${off.length - tailscaleBandNames}대` : ''
  const detail = `Tailscale로 연결하는 서버 ${off.length}대(${names}${rest})를 확인할 수 없어요`

  return (
    <div role="status" className="flex flex-none items-center gap-3 border-b border-line bg-warning-soft px-3.5 py-1.5">
      <TailscaleIcon className="size-3.5 flex-none text-warning" />
      <p title={detail} className="min-w-0 flex-1 truncate text-body">
        <b>Tailscale이 꺼져 있어요</b> <span className="text-ink-secondary">· {detail}</span>
      </p>
      <span className="flex-none text-small text-ink-secondary">켜면 바로 다시 확인해요</span>
      <Button size="sm" disabled>
        Tailscale 열기
      </Button>
    </div>
  )
}

// 내 Mac의 Tailscale이 꺼졌을 때 상단 바 아래의 띠
import { TailscaleIcon } from '../components/ui/icons'
import { TailscaleOpen } from '../features/add-server/TailscaleOpen'
import { Band } from './Band'
import { useData } from '../stores/data'
import { tailscaleBandNames } from '../config/lists'
import { shortName } from '../stores/notices'

export function TailscaleBand() {
  const servers = useData((s) => s.servers)
  const statuses = useData((s) => s.statuses)
  // 다시 확인하는 중인 서버는 뺀다
  const off = servers.filter((s) => statuses[s.id]?.kind === 'tailscale-off')
  if (off.length === 0) return null

  const names = off.slice(0, tailscaleBandNames).map((s) => shortName(s.name)).join(', ')
  const rest = off.length > tailscaleBandNames ? ` 외 ${off.length - tailscaleBandNames}대` : ''
  const returning = off.every((s) => {
    const status = statuses[s.id]
    return status?.kind === 'tailscale-off' && status.returning
  })
  const detail = `Tailscale로 연결하는 서버 ${off.length}대(${names}${rest})를 확인할 수 없어요`

  return (
    <Band
      icon={<TailscaleIcon />}
      title={returning ? 'Tailscale이 켜졌어요 · 곧 다시 확인해요' : 'Tailscale이 꺼져 있어요'}
      detail={detail}
      note={returning ? undefined : '켜면 바로 다시 확인해요'}
      action={returning ? undefined : <TailscaleOpen size="sm" />}
    />
  )
}

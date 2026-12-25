// 내 Mac의 Tailscale이 꺼졌을 때 상단 바 아래의 띠
import { TailscaleIcon } from '../components/ui/icons'
import { Button } from '../components/ui/Button'
import { Band } from './Band'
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
    <Band
      icon={<TailscaleIcon />}
      title="Tailscale이 꺼져 있어요"
      detail={detail}
      note="켜면 바로 다시 확인해요"
      action={
        <Button size="sm" disabled>
          Tailscale 열기
        </Button>
      }
    />
  )
}

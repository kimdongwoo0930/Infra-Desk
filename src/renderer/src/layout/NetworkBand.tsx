// 이 컴퓨터의 네트워크가 끊겼을 때의 띠. Tailscale 띠보다 먼저다 (둘 다면 이것만)
import { WifiOff } from 'lucide-react'
import { useOnline } from '../lib/online'
import { Band } from './Band'
import { TailscaleBand } from './TailscaleBand'

export function ConnectionBand() {
  const online = useOnline()
  if (online) return <TailscaleBand />
  return <Band icon={<WifiOff />} title="네트워크에 연결돼 있지 않아요" detail="서버를 확인할 수 없어요" note="연결되면 바로 다시 확인해요" />
}

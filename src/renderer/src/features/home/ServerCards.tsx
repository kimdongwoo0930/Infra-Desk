// 홈의 "모든 서버"를 카드로. 차례는 왼쪽 목록과 같다(그룹 → 서버). 1대여도 한 칸의 폭만 쓴다
import { useData, serversInGroup } from '../../stores/data'
import { ServerCard } from './ServerCard'
import { useHomeCards } from './useHomeCards'

export function ServerCards() {
  const servers = useData((s) => s.servers)
  const groups = useData((s) => s.groups)
  const cards = useHomeCards()
  return (
    <ul aria-label="모든 서버" className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
      {groups.flatMap((group) =>
        serversInGroup(servers, group.id).map((server) => <ServerCard key={server.id} server={server} group={group.name} card={cards[server.id]} />)
      )}
    </ul>
  )
}

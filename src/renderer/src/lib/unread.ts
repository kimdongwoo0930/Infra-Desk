// 연결은 됐는데 값을 이어서 못 읽을 때의 글. 개요는 지표 카드 위에, 모니터링 탭은 "갱신 중" 자리에 쓴다
import type { ServerOverview } from '../../../shared/models/overview'

const WHY: Record<NonNullable<ServerOverview['unread']>, string> = { timeout: '시간이 넘었어요', failed: '명령이 실패했어요' }

export const unreadText = (unread: NonNullable<ServerOverview['unread']>): string => `값을 읽지 못하고 있어요 · ${WHY[unread]}`

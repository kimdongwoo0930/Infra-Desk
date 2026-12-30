// 홈의 카드가 상태마다 무엇을 보일지. 연결이 안 된 것의 글과 버튼은 개요의 상태 상자(statusBox)가 정한 것을 쓴다.
// React와 api를 가져오지 않는다 (시험에서 바로 부른다)
import type { Server, ServerStatus } from '../../../../shared/models'
import type { HomeCard } from '../../../../shared/models/overview'
import { clock } from '../../lib/format'
import { shownKind } from '../../lib/shownKind'
import { statusLabel } from '../../lib/statusText'
import { boxOf, type BoxAction } from '../overview/statusBox'

export type CardView =
  /** 처음 읽는 중 */
  | { state: 'ghost'; kind: ServerStatus['kind'] }
  /** 연결됨. 값을 보인다 */
  | { state: 'live'; kind: ServerStatus['kind'] }
  /** 지금 값이 없다. 값도 그래프도 보이지 않는다 */
  | { state: 'off'; kind: ServerStatus['kind']; label: string; line: string; note?: string; lastAt?: number; action?: BoxAction }

/** 버튼은 하나. 다시 해도 같은 결과인 것(인증 실패)은 고치는 버튼이 먼저다 */
const pick = (actions: BoxAction[]): BoxAction | undefined =>
  actions.find((a) => a.id === 'ask-password') ?? actions.find((a) => a.id === 'reset-auth') ?? actions.find((a) => a.primary) ?? actions[0]

/** status는 지금 보여줄 상태(확인 중이면 앞 상태) */
export function cardView(
  server: Pick<Server, 'auth' | 'host'>,
  status: ServerStatus,
  online: boolean,
  card: HomeCard | undefined,
  text?: Parameters<typeof boxOf>[2],
  now = Date.now()
): CardView {
  const kind = shownKind(status.kind, online)
  if (kind === 'connected') return { state: card?.readAt === undefined ? 'ghost' : 'live', kind }
  // 앞 상태가 없는 첫 확인
  if (status.kind === 'checking') return { state: 'ghost', kind }
  const label = statusLabel(kind, status)
  const box = kind === status.kind ? boxOf(server, status, text) : null
  const since = kind === status.kind && 'since' in status ? status.since : undefined
  const picked = box ? pick(box.actions) : undefined
  // 이 컴퓨터의 네트워크가 끊긴 동안에는 다시 확인해도 알 수 없다(위의 띠가 알린다)
  const action = !online && picked?.id === 'recheck' ? undefined : picked
  return {
    state: 'off',
    kind,
    label,
    line: since === undefined ? label : `${label} · ${clock(since, now)}부터`,
    // 응답 없음은 윗줄이 같은 말이다
    ...(box && box.kind !== 'unreachable' && { note: box.title }),
    ...(card?.readAt !== undefined && { lastAt: card.readAt }),
    ...(action && { action })
  }
}

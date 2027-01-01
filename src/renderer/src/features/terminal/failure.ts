// 터미널을 열지 못한 까닭의 글. 개요의 상태 상자와 같은 말을 쓴다. React를 가져오지 않는다
import type { Server, TerminalStart } from '../../../../shared/models'
import { statusText } from '../../lib/statusText'
import { osTextFor } from '../../../../shared/config/os'
import { boxOf } from '../overview/statusBox'

export interface Failure {
  title: string
  detail: string
  /** 개요에서 답해야 풀린다 */
  overview: boolean
}

export function failureOf(
  server: Pick<Server, 'auth' | 'host'>,
  result: Extract<TerminalStart, { ok: false }>,
  text: Parameters<typeof boxOf>[2] = osTextFor('mac'),
  /** 서버에 셸이 남아 있는 탭 */
  tmux = false
): Failure {
  const title = '터미널을 열지 못했어요'
  if (result.reason === 'password') return { title: '관리자 비밀번호가 필요해요', detail: '', overview: false }
  if (result.reason === 'box') return { title: '컨테이너 셸을 열지 못했어요', detail: result.message === '컨테이너 셸을 열지 못했어요' ? '' : result.message, overview: false }
  if (result.reason === 'refused') return { title, detail: tmux ? 'tmux에 다시 붙지 못했어요' : '서버가 셸을 열어 주지 않았어요', overview: false }
  const status = result.reason === 'connect' ? result.status : undefined
  if (!status) return { title, detail: '', overview: false }
  if (status.kind === 'tailscale-off')
    return { title: statusText[status.kind], detail: 'Tailscale을 켠 뒤 다시 연결해 주세요', overview: false }
  const box = boxOf(server, status, text)
  if (!box) return { title, detail: '', overview: false }
  if (status.kind === 'unreachable') return { title: box.title, detail: box.detail, overview: false }
  return { title: box.title, detail: '개요에서 확인한 뒤 다시 연결해 주세요', overview: true }
}

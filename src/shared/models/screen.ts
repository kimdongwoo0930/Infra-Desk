// 앱을 다시 켜면 이어가는 화면의 모양. 터미널의 세션 이름과 화면의 글은 들지 않는다
import type { HistoryRange } from './overview'

export interface ServerLayout {
  /** 개요를 뺀 탭의 id, 차례대로 */
  tabs: string[]
  active: string
  /** 파일 트리. 경로만 적고 목록은 적지 않는다 */
  tree?: TreeLayout
}

export interface TreeLayout {
  /** 보던 위치 */
  root: string
  /** 펼친 폴더 */
  expanded: string[]
  selected: string | null
}

export interface ScreenLayout {
  /** 고른 서버. null이면 홈 */
  view: string | null
  servers: Record<string, ServerLayout>
  /** 모니터링 탭에서 고른 기간. 앱에 하나. 없으면 1시간 */
  monitoringRange?: Exclude<HistoryRange, '1h'>
}

export interface RestoredScreen extends ScreenLayout {
  /** 앱을 켠 뒤 처음이면 'restart', 창이나 화면을 다시 연 것이면 'reopen' */
  after: 'restart' | 'reopen'
  /** 되살릴 터미널 탭. 서버 id → 탭 id → tmux로 연 것인지 */
  terminals: Record<string, Record<string, { tmux: boolean }>>
  /** 여는 중에 화면이 멈췄을 수 있는 파일(서버 id와 경로를 NUL로 이은 것). 저절로 읽지 않는다 */
  suspect: string[]
}

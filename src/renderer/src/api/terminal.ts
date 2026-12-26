import type { ComponentType } from 'react'
import type { TerminalChannel } from '../../../shared/models'

/** 터미널을 여는 쪽(진짜 서버 또는 예시 모드의 연습용 셸)이 주는 것 */
export interface TerminalSupport {
  open(serverId: string): TerminalChannel
  /** 탭 위 줄의 이름표. 없으면 '일반 셸' */
  badge?: string
  /** 터미널 아래에 붙는 개발용 칸 */
  Debug?: ComponentType<{ channel: TerminalChannel }>
}

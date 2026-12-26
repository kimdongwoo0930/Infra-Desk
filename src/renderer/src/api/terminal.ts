import type { ComponentType } from 'react'
import type { TerminalChannel } from '../../../shared/models'

/** 터미널을 열 수 있는 쪽(지금은 예시 모드)이 주는 것 */
export interface TerminalSupport {
  open(): TerminalChannel
  /** 탭 위 줄의 이름표 */
  badge?: string
  /** 터미널 아래에 붙는 개발용 칸 */
  Debug?: ComponentType<{ channel: TerminalChannel }>
}

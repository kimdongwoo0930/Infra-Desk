import type { ComponentType } from 'react'
import type { LeftoverBridge } from '../../../shared/bridge/bridge'
import type { TerminalChannel } from '../../../shared/models'

/** 터미널을 여는 쪽(진짜 서버 또는 예시 모드의 연습용 셸)이 주는 것 */
export interface TerminalSupport {
  /** key는 서버에 남아 있던 터미널을 여는 때의, 알림에 있던 번호 */
  open(serverId: string, key?: string): TerminalChannel
  /** 남아 아직 돌고 있는 터미널 */
  leftovers: LeftoverBridge
  /** 터미널 아래에 붙는 개발용 칸 */
  Debug?: ComponentType<{ channel: TerminalChannel }>
}

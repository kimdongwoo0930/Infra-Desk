import type { ComponentType } from 'react'
import type { LeftoverBridge, TerminalFrom } from '../../../shared/bridge/bridge'
import type { TerminalChannel } from '../../../shared/models'

/** 터미널을 여는 쪽(진짜 서버 또는 예시 모드의 연습용 셸)이 주는 것 */
export interface TerminalSupport {
  /** kept: 서버에 셸이 남아 있는 탭. 열지 못해도 main이 번호를 버리지 않는다 */
  open(serverId: string, from: TerminalFrom, kept?: boolean): TerminalChannel
  /** 탭을 ×했다. 채널이 없던 탭(되살린 뒤 연결하지 않은 것)의 세션도 끝나게 */
  forget(serverId: string, tab: number): void
  /** 남아 아직 돌고 있는 터미널 */
  leftovers: LeftoverBridge
  /** 터미널 아래에 붙는 개발용 칸 */
  Debug?: ComponentType<{ channel: TerminalChannel }>
}

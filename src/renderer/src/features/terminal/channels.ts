// 탭마다의 통로. 화면 부품이 아니라 탭에 묶는다: 사용자가 ×로 닫을 때만 닫는다.
// 닫으면 서버에 남는 셸도 끝나서, 부품이 다른 까닭으로 사라질 때 닫으면 안 된다
import type { TerminalChannel } from '../../../../shared/models'

const channels = new Map<string, TerminalChannel>()
const keyOf = (serverId: string, tabId: string): string => `${serverId}:${tabId}`

export function channelOf(serverId: string, tabId: string, open: () => TerminalChannel): TerminalChannel {
  const key = keyOf(serverId, tabId)
  const channel = channels.get(key) ?? open()
  channels.set(key, channel)
  return channel
}

export function closeChannel(serverId: string, tabId: string): void {
  const key = keyOf(serverId, tabId)
  channels.get(key)?.close()
  channels.delete(key)
}

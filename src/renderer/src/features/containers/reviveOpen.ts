// [다시 켜기] 화면을 연 서버와 마지막으로 받은 목록. 앱이 켜진 동안만
import { create } from 'zustand'
import type { ReviveList } from '../../../../shared/models/containers'
import { api } from '../../api'

interface State {
  open: Record<string, true | undefined>
  lists: Record<string, ReviveList | undefined>
  searching: Record<string, true | undefined>
}

export const useRevive = create<State>()(() => ({ open: {}, lists: {}, searching: {} }))

const put = (serverId: string, list: ReviveList): void => useRevive.setState((s) => ({ lists: { ...s.lists, [serverId]: list } }))

/** 지금 아는 것만 다시 받는다. 서버를 찾지 않는다 */
export async function reloadRevive(serverId: string): Promise<void> {
  const list = await api.containers.reviveList(serverId)
  // 찾는 동안에는 찾은 끝이 아직 없다. 앞의 것을 지우지 않는다
  const before = useRevive.getState().lists[serverId]?.searched
  put(serverId, { ...list, ...(!list.searched && useRevive.getState().searching[serverId] && before && { searched: before }) })
}

export async function findRevive(serverId: string): Promise<void> {
  if (useRevive.getState().searching[serverId]) return
  useRevive.setState((s) => ({ searching: { ...s.searching, [serverId]: true } }))
  try {
    put(serverId, await api.containers.reviveFind(serverId))
  } finally {
    useRevive.setState((s) => ({ searching: { ...s.searching, [serverId]: undefined } }))
  }
}

/** 화면을 연다. 열 때마다 새로 찾는다 */
export function openRevive(serverId: string): void {
  useRevive.setState((s) => ({ open: { ...s.open, [serverId]: true } }))
  void reloadRevive(serverId)
  void findRevive(serverId)
}

export function closeRevive(serverId: string): void {
  useRevive.setState((s) => (s.open[serverId] ? { open: { ...s.open, [serverId]: undefined } } : s))
}

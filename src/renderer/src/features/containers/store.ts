// 앱이 켜진 동안만 기억하는 것: 서버마다 고른 컨테이너, 상세의 탭과 로그 보기. 저장하지 않는다
import { create } from 'zustand'
import { openTab } from '../../stores/ui'
import { hideResult } from './compose'
import { closeRevive } from './reviveOpen'
import type { Picked } from './rules'

export type DetailTab = 'logs' | 'info' | 'env'

/** asked: 삭제를 시켰고 결과를 모른다. done: 지워졌다 */
export type Removal = 'asked' | 'done'

export const removalKey = (serverId: string, containerId: string): string => `${serverId}\n${containerId}`

export const useContainersUi = create<{ picked: Record<string, Picked>; removals: Record<string, Removal>; tab: DetailTab; live: boolean; stamps: boolean; wrap: boolean }>()(() => ({
  picked: {},
  removals: {},
  tab: 'logs',
  live: true,
  stamps: true,
  wrap: true
}))

export function pick(serverId: string, picked: Picked | undefined): void {
  useContainersUi.setState((s) => {
    const { [serverId]: _, ...rest } = s.picked
    return { picked: picked ? { ...rest, [serverId]: picked } : rest }
  })
}

export function markRemoval(serverId: string, containerId: string, removal: Removal | undefined): void {
  useContainersUi.setState((s) => {
    const { [removalKey(serverId, containerId)]: _, ...rest } = s.removals
    return { removals: removal ? { ...rest, [removalKey(serverId, containerId)]: removal } : rest }
  })
}

/** 개요의 카드에서 누른 것: 컨테이너 탭을 그것을 고른 채 연다 */
export function openContainer(serverId: string, picked?: Picked): void {
  if (picked) {
    // 보던 결과나 [다시 켜기]가 상세를 가리지 않게
    pick(serverId, picked)
    hideResult(serverId)
    closeRevive(serverId)
  }
  openTab(serverId, 'containers')
}

/** 개요의 카드 머리: 전에 고른 것과 보던 결과·[다시 켜기]를 닫고 목록을 연다 */
export function openContainerList(serverId: string): void {
  pick(serverId, undefined)
  hideResult(serverId)
  closeRevive(serverId)
  openTab(serverId, 'containers')
}

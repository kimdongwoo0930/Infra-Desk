// 판에서 앱이 켜진 동안만 기억하는 것: 서버마다 [볼륨], 고른 마디, 보던 자리와 크기. 판의 라이브러리를 가져오지 않는다
import { create } from 'zustand'
import type { Places, View } from './layout'

export const useBoard = create<{ volumes: Record<string, boolean | undefined>; selected: Record<string, string | undefined>; /** 옮긴 자리. 아직 읽지 않았으면 없다 */ places: Record<string, Places | undefined> }>()(() => ({ volumes: {}, selected: {}, places: {} }))

export const NO_PLACES: Places = { areas: {}, cards: {} }

export const setPlaces = (serverId: string, places: Places): void => useBoard.setState((s) => ({ places: { ...s.places, [serverId]: places } }))

export const select = (serverId: string, key: string | undefined): void => useBoard.setState((s) => (s.selected[serverId] === key ? s : { selected: { ...s.selected, [serverId]: key } }))

export const toggleVolumes = (serverId: string): void => useBoard.setState((s) => ({ volumes: { ...s.volumes, [serverId]: !s.volumes[serverId] } }))

export const memory = {
  views: new Map<string, View>(),
  /** 사용자가 밀거나 크기를 바꾼 서버. 처음의 맞춤 그대로면 [볼륨]을 켜고 끌 때 다시 맞춘다 */
  touched: new Set<string>(),
  /** 처음 열었을 때의 칸의 가로 ÷ 세로. 폭이 바뀌어도 자리가 바뀌지 않게 */
  aspects: new Map<string, number>(),
  /** [자세히]로 나간 마디. 돌아오면 그 칸에 포커스 */
  returns: new Map<string, string>()
}

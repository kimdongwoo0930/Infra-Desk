// 판에서 옮긴 자리. 목에서는 앱이 켜진 동안만
import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { BoardPlaces } from '../../../shared/models/containers'

type Api = Pick<InfraDeskApi['containers'], 'boardPlaces' | 'saveBoardPlaces'>

export function boardMock(): Api {
  const saved = new Map<string, BoardPlaces>()
  return {
    async boardPlaces(serverId) {
      return saved.get(serverId) ?? { areas: {}, cards: {} }
    },
    async saveBoardPlaces(serverId, places) {
      if (places === null) return void saved.delete(serverId)
      const before = saved.get(serverId)
      saved.set(serverId, { areas: { ...before?.areas, ...places.areas }, cards: { ...before?.cards, ...places.cards } })
    }
  }
}

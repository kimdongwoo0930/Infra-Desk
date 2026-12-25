// 서버의 상태와 서버 정보를 두는 한 곳. 메모리에만 있고, 바뀌면 알린다
import type { ServerInfo, ServerStatus } from '../../../shared/models/status'

export interface BoardOptions {
  statusesChanged: (all: Record<string, ServerStatus>) => void
  infosChanged: (all: Record<string, ServerInfo>) => void
}

export function createBoard({ statusesChanged, infosChanged }: BoardOptions) {
  let statuses: Record<string, ServerStatus> = {}
  let infos: Record<string, ServerInfo> = {}
  /** "응답 없음"이 시작된 때. 다시 해 봐도 처음 안 된 때를 그대로 보여준다 */
  const downSince = new Map<string, number>()

  /** 화면에 알리기. 창이 닫히는 중이라 실패해도 정리와 다음 항목은 이어서 한다 */
  function notify(send: () => void): void {
    try {
      send()
    } catch (error) {
      console.error('화면에 알리지 못했어요', error)
    }
  }

  const put = <T>(all: Record<string, T>, id: string, value: T | undefined): Record<string, T> => {
    const { [id]: _old, ...rest } = all
    return value === undefined ? rest : { ...rest, [id]: value }
  }

  return {
    get: (id: string): ServerStatus | undefined => statuses[id],
    set(id: string, status: ServerStatus | undefined): void {
      if (!status && !statuses[id]) return
      let next = status
      if (status?.kind === 'unreachable') {
        const since = downSince.get(id) ?? status.since
        downSince.set(id, since)
        next = { ...status, since }
      } else if (status?.kind !== 'checking') downSince.delete(id)
      statuses = put(statuses, id, next)
      notify(() => statusesChanged(structuredClone(statuses)))
    },
    /** 연결이 끊긴 때. 다시 연결하지 못하면 이때부터 "응답 없음"이다 */
    lost(id: string, at: number): void {
      downSince.set(id, at)
    },
    /** 아직 "응답 없음"으로 보이지 않는 실패. 처음 것의 때를 둔다 */
    failedAt(id: string, at: number): void {
      if (!downSince.has(id)) downSince.set(id, at)
    },
    setInfo(id: string, info: ServerInfo | undefined): void {
      if (!info && !infos[id]) return
      infos = put(infos, id, info)
      notify(() => infosChanged(structuredClone(infos)))
    },
    forget(id: string): void {
      downSince.delete(id)
      this.set(id, undefined)
      this.setInfo(id, undefined)
    },
    statuses: (): Record<string, ServerStatus> => structuredClone(statuses),
    infos: (): Record<string, ServerInfo> => structuredClone(infos)
  }
}

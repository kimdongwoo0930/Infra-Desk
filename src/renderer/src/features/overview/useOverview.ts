import { useLayoutEffect, useState } from 'react'
import type { ContainersView } from '../../../../shared/models/containers'
import type { ServerOverview } from '../../../../shared/models'
import { api } from '../../api'

/** 개요를 보는 동안만 켠다. 서버가 바뀌면 화면을 새로 만들어서(key) 앞 값이 남지 않는다 */
export function useOverview(serverId: string): ServerOverview | undefined {
  const [overview, setOverview] = useState<ServerOverview>()
  // 읽어 둔 값이 있으면 화면을 그리기 전에 받는다
  useLayoutEffect(() => api.overview.watch(serverId, setOverview), [serverId])
  return overview
}

/** 개요의 컨테이너 카드. on이 아니면(기능 꺼짐) 아무것도 보지 않는다 */
export function useContainerSummary(serverId: string, on: boolean): ContainersView | undefined {
  const [view, setView] = useState<ContainersView>()
  useLayoutEffect(() => (on ? api.containers.watch(serverId, 'summary', setView) : undefined), [serverId, on])
  return view
}

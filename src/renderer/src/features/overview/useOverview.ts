import { useEffect, useState } from 'react'
import type { ServerOverview } from '../../../../shared/models'
import { api } from '../../api'

/** 서버마다 마지막에 본 값. 다시 들어오면 고스트 대신 이것부터 보여준다 */
const cache = new Map<string, ServerOverview>()

/** 개요를 보는 동안만 켠다. 서버가 바뀌면 화면을 새로 만들어서(key) 앞 값이 남지 않는다 */
export function useOverview(serverId: string): ServerOverview | undefined {
  const [overview, setOverview] = useState(() => cache.get(serverId))
  useEffect(
    () =>
      api.overview.watch(serverId, (next) => {
        cache.set(serverId, next)
        setOverview(next)
      }),
    [serverId]
  )
  return overview
}

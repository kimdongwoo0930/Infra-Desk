// 이 화면이 떠 있고 창이 보이는 동안 Tailscale 목록을 읽는다. everyMs가 없으면 바뀔 때만
import { useCallback, useEffect, useRef } from 'react'
import type { TailscaleList } from '../../../../shared/models/importFrom'
import { api } from '../../api'
import { whenData } from '../../stores/data'
import { createPoller } from './poller'

export function useTailscale(got: (list: TailscaleList) => void, { everyMs, enabled = true }: { everyMs?: number; enabled?: boolean } = {}): () => void {
  const latest = useRef(got)
  latest.current = got
  const now = useRef<() => void>(() => {})

  useEffect(() => {
    if (!enabled) return
    const poller = createPoller<TailscaleList>({
      async read() {
        const list = await api.importFrom.tailscale().catch((): TailscaleList => ({ state: 'unreadable' }))
        // "이미 추가됨"을 알려면 서버 목록이 있어야 한다
        await whenData((d) => d.loaded)
        return list
      },
      got: (list) => latest.current(list),
      everyMs,
      visible: () => document.visibilityState === 'visible',
      subscribe(again) {
        const stop = api.importFrom.tailscaleChanged(again)
        document.addEventListener('visibilitychange', again)
        return () => {
          stop()
          document.removeEventListener('visibilitychange', again)
        }
      }
    })
    now.current = poller.now
    return poller.stop
  }, [everyMs, enabled])

  return useCallback(() => now.current(), [])
}

// 저장한 서버의 연결 확인. 서버마다 마지막 것 하나를 들고 있어서 다른 서버를 봐도 계속된다.
// 메모리에만 두고, 새로 고치면 처음부터다
import { create } from 'zustand'
import type { ConnectionCheck, Result, Unsubscribe } from '../../../../shared/models'
import { api } from '../../api'
import { useData } from '../../stores/data'

export interface ServerCheck {
  /** 시작한 답이 오기 전에는 null */
  check: ConnectionCheck | null
  /** 끝난 시각 */
  at?: number
  /** 시작하지 못했거나 신뢰하지 못한 까닭 */
  error?: string
}

export const useChecks = create<{ byServer: Record<string, ServerCheck> }>()(() => ({ byServer: {} }))

const stops = new Map<string, Unsubscribe>()
/** 새로 시작하거나 버리면 올라가서, 늦게 온 답을 버린다 */
const runs = new Map<string, number>()

function put(serverId: string, value: ServerCheck | undefined): void {
  useChecks.setState(({ byServer }) => {
    const { [serverId]: _old, ...rest } = byServer
    return { byServer: value ? { ...rest, [serverId]: value } : rest }
  })
}

const finished = (check: ConnectionCheck | null | undefined): boolean => check?.result === 'ok' || check?.result === 'failed'

/** 듣던 것을 그만두고 새 번호를 준다 */
function reset(serverId: string): number {
  stops.get(serverId)?.()
  stops.delete(serverId)
  const run = (runs.get(serverId) ?? 0) + 1
  runs.set(serverId, run)
  return run
}

/** 화면에서 버린다. 진행 중이면 main의 확인도 그만둔다 */
export function forgetServerCheck(serverId: string): void {
  const check = useChecks.getState().byServer[serverId]?.check
  reset(serverId)
  put(serverId, undefined)
  if (check && !finished(check)) void api.check.cancel(check.id)
}

async function follow(serverId: string, start: () => Promise<Result<string>>): Promise<void> {
  const run = reset(serverId)
  put(serverId, { check: null })
  const started = await start()
  if (run !== runs.get(serverId)) return void (started.ok && api.check.cancel(started.value))
  if (!started.ok) return put(serverId, { check: null, error: started.message })
  stops.set(
    serverId,
    api.check.watch(started.value, (check) => {
      if (run !== runs.get(serverId)) return
      const last = useChecks.getState().byServer[serverId]
      // 끝난 뒤의 취소는 main이 기록을 치운 것이라 보이던 결과를 둔다
      if (check.result === 'cancelled') return finished(last?.check) ? undefined : forgetServerCheck(serverId)
      put(serverId, { check, at: finished(check) ? (last?.at ?? Date.now()) : undefined })
    })
  )
}

export const startServerCheck = (serverId: string, askPassword = false): Promise<void> =>
  follow(serverId, () => api.check.startSaved(serverId, askPassword))

/** 보여준 새 지문을 신뢰하고 그 자리에서 다시 확인한다 */
export async function trustChangedKey(serverId: string, fingerprint: string): Promise<void> {
  const entry = useChecks.getState().byServer[serverId]
  if (!entry?.check) return
  const result = await api.check.trustChangedKey(entry.check.id, fingerprint)
  if (!result.ok) return put(serverId, { ...entry, error: result.message })
  await follow(serverId, async () => result)
}

/** 서버 추가에서 확인하고 저장한 결과를 개요에서도 보인다 */
export function seedServerCheck(serverId: string, check: ConnectionCheck): void {
  if (!finished(check)) return
  reset(serverId)
  put(serverId, { check, at: Date.now() })
}

useData.subscribe((data, before) => {
  if (data.servers === before.servers) return
  const now = new Set(data.servers.map((s) => s.id))
  for (const { id } of before.servers) if (!now.has(id)) forgetServerCheck(id)
})

// api에서 받은 것을 한 곳에 둔다. 화면은 여기서 읽기만 한다
import { create } from 'zustand'
import type {
  AppInfo,
  DataUsage,
  DeepPartial,
  Server,
  ServerGroup,
  ServerStatus,
  ServerSummary,
  Settings,
  SshKey
} from '../../../shared/models'
import { api } from '../api'

interface DataState {
  loaded: boolean
  servers: Server[]
  groups: ServerGroup[]
  keys: SshKey[]
  statuses: Record<string, ServerStatus>
  summaries: Record<string, ServerSummary>
  settings: Settings | null
  app: AppInfo | null
  usage: DataUsage | null
  checkingUpdate: boolean
}

export const useData = create<DataState>()(() => ({
  loaded: false,
  servers: [],
  groups: [],
  keys: [],
  statuses: {},
  summaries: {},
  settings: null,
  app: null,
  usage: null,
  checkingUpdate: false
}))

export function startData(): () => void {
  let latest = 0
  const load = async (): Promise<void> => {
    const request = ++latest
    const [servers, groups, keys, usage] = await Promise.all([
      api.servers.list(),
      api.groups.list(),
      api.keys.list(),
      api.data.usage()
    ])
    // 늦게 온 예전 답은 버린다
    if (request !== latest) return
    useData.setState({ loaded: true, servers, groups: groups.sort((a, b) => a.order - b.order), keys, usage })
  }
  void load()
  void api.settings.get().then((settings) => useData.setState({ settings }))
  void api.app.info().then((app) => useData.setState({ app }))
  const stops = [
    api.servers.changed(() => void load()),
    api.servers.statuses((statuses) => useData.setState({ statuses })),
    api.overview.summaries((summaries) => useData.setState({ summaries })),
    api.settings.changed((settings) => saving === 0 && useData.setState({ settings }))
  ]
  return () => stops.forEach((stop) => stop())
}

/** 아직 저장이 끝나지 않은 설정 변경 수 */
let saving = 0

const merge = <T>(base: T, patch: unknown): T =>
  typeof base === 'object' && base !== null && typeof patch === 'object' && patch !== null
    ? (Object.fromEntries(
        Object.entries({ ...base, ...patch }).map(([key, value]) => [key, merge((base as never)[key], value)])
      ) as T)
    : ((patch === undefined ? base : patch) as T)

// 화면에는 바로 반영한다. 연달아 눌러도 방금 바꾼 값에서 계산한다
export function changeSettings(patch: (current: Settings) => DeepPartial<Settings>): void {
  const current = useData.getState().settings
  if (!current) return
  const change = patch(current)
  useData.setState({ settings: merge(current, change) })
  saving++
  void api.settings.update(change).then((settings) => {
    if (--saving === 0) useData.setState({ settings })
  })
}

/** 확인하는 중에 다시 눌러도 한 번만 실행한다 */
export async function checkUpdate(): Promise<void> {
  if (useData.getState().checkingUpdate) return
  useData.setState({ checkingUpdate: true })
  const result = await api.app.checkUpdate()
  useData.setState((s) => ({
    checkingUpdate: false,
    app: result.ok && s.app ? { ...s.app, lastCheckedAt: result.value.checkedAt } : s.app
  }))
}

/** 화면의 데이터가 조건에 맞을 때까지 기다린다 */
export function whenData(ready: (data: DataState) => boolean): Promise<void> {
  if (ready(useData.getState())) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = useData.subscribe((data) => {
      if (!ready(data)) return
      stop()
      resolve()
    })
  })
}

/** 지운 서버가 목록에서 빠질 때까지 기다린다 */
export const whenServerGone = (id: string): Promise<void> => whenData((d) => !d.servers.some((s) => s.id === id))

export const serversInGroup = (servers: Server[], groupId: string): Server[] =>
  servers.filter((s) => s.groupId === groupId).sort((a, b) => a.order - b.order)

// api에서 받은 것을 한 곳에 둔다. 화면은 여기서 읽기만 한다
import { create } from 'zustand'
import type {
  AppInfo,
  DataUsage,
  DeepPartial,
  Problem,
  Server,
  ServerGroup,
  ServerInfo,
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
  infos: Record<string, ServerInfo>
  summaries: Record<string, ServerSummary>
  settings: Settings | null
  app: AppInfo | null
  usage: DataUsage | null
  /** 저장한 것을 읽거나 쓰지 못한 것. 알림창으로 띄우면 비운다 */
  problems: Problem[]
}

export const useData = create<DataState>()(() => ({
  loaded: false,
  servers: [],
  groups: [],
  keys: [],
  statuses: {},
  infos: {},
  summaries: {},
  settings: null,
  app: null,
  usage: null,
  problems: []
}))

/** 명령 기록처럼 알림 없이 늘어나는 것이 있어서, 보여주기 전에 다시 센다 */
export const refreshUsage = (): Promise<void> => api.data.usage().then((usage) => useData.setState({ usage }))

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
    api.servers.infos((infos) => useData.setState({ infos })),
    api.overview.summaries((summaries) => useData.setState({ summaries })),
    api.settings.changed((settings) => saving === 0 && useData.setState({ settings })),
    api.app.problems((problem) => useData.setState((s) => ({ problems: [...s.problems, problem] })))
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

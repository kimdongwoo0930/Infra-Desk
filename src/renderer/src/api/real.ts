// 저장은 main이 한다. 아직 만들지 않은 것은 지어낸 값 없이 "없음"으로 답한다
import { version } from '../../../../package.json'
import type { InfraDeskApi } from '../../../shared/api'
import { REAL_FEATURES, type Features } from '../../../shared/features'
import type { Server, ServerStatus, ServerSummary } from '../../../shared/models'
import { fail } from '../../../shared/serverRules'

export const features: Features = REAL_FEATURES

/** 설정이 main으로 옮겨 가기 전에 화면에 저장하던 이름 */
const LEGACY_SETTINGS = 'infradesk.settings'

const { store } = window.api

const none = (): (() => void) => () => {}
const unavailable = async (message: string) => fail('unavailable', message)

// 상태는 아직 읽지 않는다. 목록을 읽을 때 같이 알려서 새 서버가 "확인 중"으로 보이지 않게 한다
const watchers = new Set<(all: Record<string, ServerStatus>) => void>()
let statuses: Record<string, ServerStatus> = {}

async function listServers(): Promise<Server[]> {
  const servers = await store.servers.list()
  statuses = Object.fromEntries(servers.map((s) => [s.id, { kind: 'unknown' } as const]))
  watchers.forEach((cb) => cb(statuses))
  return servers
}

export const api: InfraDeskApi = {
  servers: {
    list: listServers,
    changed: (cb) => store.onDataChanged(cb),
    statuses(cb) {
      watchers.add(cb)
      cb(statuses)
      return () => watchers.delete(cb)
    },
    save: (draft) => store.servers.save(draft),
    move: (id, groupId, order) => store.servers.move(id, groupId, order),
    remove: (id) => store.servers.remove(id),
    recheck: async () => {}
  },
  groups: store.groups,
  keys: store.keys,
  check: {
    start: () => Promise.reject(new Error('연결 확인은 아직 할 수 없어요')),
    watch: none,
    trustHostKey: async () => {},
    cancel: async () => {}
  },
  importFrom: {
    sshConfig: () => unavailable('ssh config에서 가져오기는 아직 할 수 없어요'),
    tailscale: none
  },
  overview: {
    watch(_serverId, cb) {
      cb({ snapshot: null, lastHour: [], attempts: [] })
      return () => {}
    },
    summaries(cb: (all: Record<string, ServerSummary>) => void) {
      cb({})
      return () => {}
    }
  },
  files: {
    home: () => unavailable('파일 보기는 아직 할 수 없어요'),
    list: () => unavailable('파일 보기는 아직 할 수 없어요')
  },
  settings: {
    async get() {
      const old = localStorage.getItem(LEGACY_SETTINGS)
      // 한 번만 옮긴다. 옮긴 글은 지우지 않고 다른 이름으로 둔다
      if (old !== null && (await store.settings.importLegacy(old))) {
        localStorage.setItem(`${LEGACY_SETTINGS}.imported`, old)
        localStorage.removeItem(LEGACY_SETTINGS)
      }
      return store.settings.get()
    },
    update: (patch) => store.settings.update(patch),
    changed: (cb) => store.settings.onChanged(cb)
  },
  data: {
    usage: () => store.data.usage(),
    // 모니터링 기록은 아직 쌓지 않는다
    clearMonitoring: async () => ({ ok: true, value: undefined }),
    clearSecrets: () => store.data.clearSecrets(),
    openFolder: () => store.data.openFolder()
  },
  app: {
    info: async () => ({ version, releaseNotes: [], lastCheckedAt: null }),
    checkUpdate: () => unavailable('새 버전 확인은 아직 할 수 없어요'),
    problems(cb) {
      const take = (): void => void store.problems.take().then((all) => all.forEach(cb))
      const stop = store.problems.onChanged(take)
      take()
      return stop
    }
  }
}

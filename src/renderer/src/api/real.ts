// 저장은 main이 한다. 아직 만들지 않은 것은 지어낸 값 없이 "없음"으로 답한다
import { version } from '../../../../package.json'
import type { InfraDeskApi } from '../../../shared/bridge/api'
import { REAL_FEATURES, type Features } from '../../../shared/config/features'
import type { ConnectionCheck, HomeCard, Server, ServerInfo, ServerStatus, ServerSummary } from '../../../shared/models'
import { fail } from '../../../shared/rules/serverRules'
import { realTerminal } from './realTerminal'
import type { TerminalSupport } from './terminal'

export const features: Features = REAL_FEATURES
export const terminalSupport: TerminalSupport | null = realTerminal(window.api.terminal, window.api.leftovers)

/** 설정이 main으로 옮겨 가기 전에 화면에 저장하던 이름 */
const LEGACY_SETTINGS = 'infradesk.settings'

const { store } = window.api
/** 개발 중에 preload를 다시 켜기 전의 앱과 시험의 가짜에는 없다 */
const monitoring = window.api.monitoring
const containers = window.api.containers
/** 로그를 열 때마다 새 번호 */
let logKey = 0

const unavailable = async (message: string) => fail('unavailable', message)

/** 개발 중에 main과 preload를 다시 켜기 전의 앱에는 새 함수가 없다. 던지지 않고 실패로 돌아온다 */
const later = <T>(call: () => Promise<T>) => call().catch(() => unavailable('앱을 껐다 켠 뒤에 할 수 있어요'))

// 상태는 main이 정한다. main이 아직 말하지 않은 서버는 "확인 안 함".
// 목록을 읽을 때 같이 알려서 새 서버가 "확인 중"으로 보이지 않게 한다
const watchers = new Set<(all: Record<string, ServerStatus>) => void>()
let statuses: Record<string, ServerStatus> = {}
let checked: Record<string, ServerStatus> = {}

function publish(ids: string[]): void {
  statuses = Object.fromEntries(ids.map((id) => [id, checked[id] ?? { kind: 'unknown' }]))
  watchers.forEach((cb) => cb(statuses))
}
store.servers.onStatuses((all) => {
  checked = all
  publish(Object.keys(statuses))
})

const infoWatchers = new Set<(all: Record<string, ServerInfo>) => void>()
let infos: Record<string, ServerInfo> = {}
function publishInfos(all: Record<string, ServerInfo>): void {
  infos = all
  infoWatchers.forEach((cb) => cb(infos))
}
store.servers.onInfos(publishInfos)
// 화면을 새로 고쳐도 읽어 둔 것을 받는다
void store.servers.infos().then(publishInfos)

async function listServers(): Promise<Server[]> {
  const [servers, all] = await Promise.all([store.servers.list(), store.servers.statuses()])
  checked = all
  publish(servers.map((s) => s.id))
  return servers
}

// 시작한 답보다 알림이 먼저 올 수 있어서 마지막 모습을 들고 있는다
const lastChecks = new Map<string, ConnectionCheck>()
const checkWatchers = new Map<string, Set<(c: ConnectionCheck) => void>>()
store.check.onChanged((check) => {
  if (check.result === 'cancelled') lastChecks.delete(check.id)
  else lastChecks.set(check.id, check)
  checkWatchers.get(check.id)?.forEach((cb) => cb(check))
})

export const api: InfraDeskApi = {
  screen: {
    restore: () => window.api.screen.restore(),
    save: (layout) => window.api.screen.save(layout),
    opening: (key, on) => window.api.screen.opening(key, on),
    claimMarkNotice: () => window.api.screen.claimMarkNotice()
  },
  servers: {
    list: listServers,
    changed: (cb) => store.onDataChanged(cb),
    statuses(cb) {
      watchers.add(cb)
      cb(statuses)
      return () => watchers.delete(cb)
    },
    infos(cb) {
      infoWatchers.add(cb)
      cb(infos)
      return () => infoWatchers.delete(cb)
    },
    save: (draft, checkId) => store.servers.save(draft, checkId),
    update: (id, draft, checkId) => later(async () => store.servers.update(id, draft, checkId)),
    move: (id, groupId, order) => store.servers.move(id, groupId, order),
    remove: (id) => store.servers.remove(id),
    recheck: (id) => store.servers.recheck(id)
  },
  groups: store.groups,
  keys: {
    ...store.keys,
    rename: (id, name) => later(async () => store.keys.rename(id, name)),
    remove: (id) => later(async () => store.keys.remove(id))
  },
  check: {
    start: (draft) => store.check.start(draft),
    startSaved: (serverId, askPassword = false) => store.check.startSaved(serverId, askPassword),
    startEdit: (serverId, draft) => later(async () => store.check.startEdit(serverId, draft)),
    watch(checkId, cb) {
      const set = checkWatchers.get(checkId) ?? new Set()
      checkWatchers.set(checkId, set.add(cb))
      const last = lastChecks.get(checkId)
      if (last) cb(last)
      return () => set.delete(cb)
    },
    trustHostKey: (checkId) => store.check.trust(checkId),
    answer: (checkId, value, remember) => store.check.answer(checkId, value, remember),
    openLogin: (checkId) => store.check.openLogin(checkId),
    trustChangedKey: (checkId, fingerprint) => store.check.trustChangedKey(checkId, fingerprint),
    cancel(checkId) {
      lastChecks.delete(checkId)
      checkWatchers.delete(checkId)
      return store.check.cancel(checkId)
    }
  },
  importFrom: {
    sshConfig: () => store.importFrom.sshConfig(),
    // main과 preload를 다시 켜기 전의 앱에서도 던지지 않고 실패로 돌아오게 async로 감싼다
    tailscale: async () => store.importFrom.tailscale(),
    tailscaleChanged: (cb) => store.importFrom.onTailscaleChanged?.(cb) ?? (() => {}),
    tailscaleOpener: async () => store.importFrom.tailscaleOpener(),
    openTailscale: async () => store.importFrom.openTailscale()
  },
  overview: {
    watch(serverId, cb) {
      // 읽어 둔 것은 화면을 그리기 전에. 그래야 고스트가 한 번 깜빡이지 않는다
      cb(monitoring?.now(serverId) ?? { snapshot: null, lastHour: [], attempts: [] })
      if (!monitoring) return () => {}
      const stop = monitoring.onOverview(({ id, overview }) => id === serverId && cb(overview))
      void monitoring.watch(serverId)
      return () => {
        stop()
        void monitoring.unwatch(serverId)
      }
    },
    summaries(cb: (all: Record<string, ServerSummary>) => void) {
      let all: Record<string, ServerSummary> = {}
      cb(all)
      if (!monitoring) return () => {}
      const stop = monitoring.onSummary(({ id, summary }) => {
        const { [id]: old, ...rest } = all
        if (!summary && !old) return
        all = summary ? { ...rest, [id]: summary } : rest
        cb(all)
      })
      void monitoring.summaries().then((known) => cb((all = { ...known, ...all })))
      return stop
    },
    cards(cb) {
      if (!monitoring) {
        cb({})
        return () => {}
      }
      let all: Record<string, HomeCard> = {}
      const stop = monitoring.onCard(({ id, card }) => cb((all = { ...all, [id]: card })))
      void monitoring.watchHome().then((known) => cb((all = { ...known, ...all })))
      return () => {
        stop()
        void monitoring.unwatchHome()
      }
    },
    portNames: (serverId) => later(async () => window.api.monitoring.portNames(serverId)),
    portUnlock: (serverId, password) => later(async () => window.api.monitoring.portUnlock(serverId, password)),
    portCancel: async (serverId) => monitoring?.portCancel(serverId)
  },
  containers: {
    watch(serverId, kind, cb) {
      if (!containers) return () => {}
      const stop = containers.onChanged(({ id, view }) => id === serverId && cb(view))
      void containers.watch(serverId, kind).then(cb)
      return () => {
        stop()
        void containers.unwatch(serverId, kind)
      }
    },
    logs(serverId, containerId, options, on) {
      if (!containers?.openLog) return { opened: Promise.resolve({ state: 'failed', why: 'failed' }), close: () => {} }
      const key = ++logKey
      let open = true
      const stop = containers.onLog((batch) => {
        if (batch.key !== key) return
        on(batch)
        // 받은 만큼만 더 온다
        void containers.ackLog(key)
      })
      return {
        opened: containers.openLog(serverId, containerId, { key, ...options }),
        close() {
          if (!open) return
          open = false
          stop()
          void containers.closeLog(key)
        }
      }
    },
    saveLog: (serverId, containerId, text) => containers?.saveLog?.(serverId, containerId, text) ?? unavailable('앱을 다시 켜 주세요'),
    openEnv: async (serverId, containerId) => (await containers?.openEnv?.(serverId, containerId)) ?? { state: 'failed', why: 'failed' },
    revealEnv: async (serverId, containerId, at) => containers?.revealEnv?.(serverId, containerId, at),
    closeEnv: async () => containers?.closeEnv?.(),
    askSecrets: async (serverId, containerId) => (await containers?.askSecrets?.(serverId, containerId)) ?? 'failed',
    unlockSecrets: async (serverId, containerId, password) => (await containers?.unlockSecrets?.(serverId, containerId, password)) ?? { state: 'failed', message: '할 수 없어요' },
    cancelSecrets: async () => containers?.cancelSecrets?.(),
    refresh: async (serverId) => containers?.refresh(serverId),
    unlock: (serverId, password) => later(async () => window.api.containers.unlock(serverId, password)),
    cancel: async (serverId) => containers?.cancel(serverId),
    change: async (serverId, containerId, change) => (await containers?.change?.(serverId, containerId, change)) ?? { state: 'failed' },
    onEnvCleared: (cb) => containers?.onEnvCleared?.(cb) ?? (() => {}),
    remove: async (serverId, containerId) => (await containers?.remove?.(serverId, containerId)) ?? { state: 'failed' },
    composeCheck: async (serverId, project) => (await containers?.composeCheck?.(serverId, project)) ?? { state: 'failed' },
    composeCheckFile: async (serverId, at) => (await containers?.composeCheckFile?.(serverId, at)) ?? { state: 'failed' },
    composeCheckPath: async (serverId, path) => (await containers?.composeCheckPath?.(serverId, path)) ?? { state: 'failed' },
    reviveList: async (serverId) => (await containers?.reviveList?.(serverId)) ?? { files: [], removed: [] },
    reviveFind: async (serverId) => (await containers?.reviveFind?.(serverId)) ?? { files: [], removed: [], searched: 'failed' },
    reviveForget: async (serverId, at, service) => containers?.reviveForget?.(serverId, at, service),
    boardPlaces: async (serverId) => (await containers?.boardPlaces?.(serverId)) ?? { areas: {}, cards: {} },
    saveBoardPlaces: async (serverId, places) => containers?.saveBoardPlaces?.(serverId, places),
    composeStart: async (serverId, project, ticket, options) => (await containers?.composeStart?.(serverId, project, ticket, options)) ?? { state: 'failed' },
    composeResume: async (serverId, project) => (await containers?.composeResume?.(serverId, project)) ?? { state: 'failed' },
    pullStart: async (serverId, at) => (await containers?.pullStart?.(serverId, at)) ?? { state: 'failed' },
    pullList: async (serverId) => (await containers?.pullList?.(serverId)) ?? [],
    pullResume: async (serverId, image) => (await containers?.pullResume?.(serverId, image)) ?? { state: 'failed' },
    onPull: (cb) => containers?.onPull?.(({ id, run }) => cb(id, run)) ?? (() => {}),
    composeRun: async (serverId, project) => containers?.composeRun?.(serverId, project),
    composeDismiss: async (serverId, project) => containers?.composeDismiss?.(serverId, project),
    onCompose: (cb) => containers?.onCompose?.(({ id, run }) => cb(id, run)) ?? (() => {}),
    reviveImages: async (serverId) => (await containers?.reviveImages?.(serverId)) ?? { state: 'failed', images: [], unnamed: 0 },
    reviveForm: async (serverId, at, again) => (await containers?.reviveForm?.(serverId, at, again)) ?? { state: 'failed' },
    reviveRun: async (serverId, at, spec, again) => (await containers?.reviveRun?.(serverId, at, spec, again)) ?? { state: 'failed' },
    onLocked: (cb) => containers?.onLocked?.(cb) ?? (() => {})
  },
  monitoring: {
    watch(serverId, cb) {
      cb(monitoring?.now(serverId) ?? { snapshot: null, lastHour: [], attempts: [] })
      if (!monitoring) return () => {}
      const stop = monitoring.onOverview(({ id, overview }) => id === serverId && cb(overview))
      void monitoring.watchTab(serverId)
      return () => {
        stop()
        void monitoring.unwatchTab(serverId)
      }
    },
    history: async (serverId, range) => monitoring?.history(serverId, range) ?? { from: 0, to: 0, stepMs: 0, buckets: [] }
  },
  files: {
    home: (serverId) => later(async () => window.api.files.home(serverId)),
    list: (serverId, path) => later(async () => window.api.files.list(serverId, path)),
    read: (serverId, path) => later(async () => window.api.files.read(serverId, path)),
    save: (serverId, path, ticket, text, asAdmin) => later(async () => window.api.files.save(serverId, path, ticket, text, asAdmin)),
    sudoAsks: (serverId, path, folder) => later(async () => window.api.files.sudoAsks(serverId, path, folder)),
    unlock: (serverId, password) => later(async () => window.api.files.unlock(serverId, password)),
    unlockCancel: async (serverId) => window.api.files.unlockCancel(serverId),
    settle: async (serverId, path) => window.api.files.settle(serverId, path),
    check: async (serverId, path) => window.api.files.check(serverId, path),
    progress: async (serverId, path) => window.api.files.progress(serverId, path),
    drop: async (serverId, path) => window.api.files.drop(serverId, path),
    create: (serverId, folder, name, kind, asAdmin) => later(async () => window.api.files.create(serverId, folder, name, kind, asAdmin)),
    rename: (serverId, path, name, asAdmin) => later(async () => window.api.files.rename(serverId, path, name, asAdmin)),
    removeLook: (serverId, paths, asAdmin) => later(async () => window.api.files.removeLook(serverId, paths, asAdmin)),
    removeCount: (serverId, ticket) => later(async () => window.api.files.removeCount(serverId, ticket)),
    removeDrop: async (serverId) => window.api.files.removeDrop(serverId),
    remove: (serverId, ticket) => later(async () => window.api.files.remove(serverId, ticket)),
    pasteLook: (serverId, sources, folder, asAdmin) => later(async () => window.api.files.pasteLook(serverId, sources, folder, asAdmin)),
    paste: (serverId, source, folder, mode, asAdmin, name) => later(async () => window.api.files.paste(serverId, source, folder, mode, asAdmin, name)),
    pasteCancel: async (serverId) => window.api.files.pasteCancel(serverId)
  },
  transfers: window.api.transfers,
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
    clearMonitoring: () => later(async () => store.data.clearMonitoring()),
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

// 컨테이너를 화면에 잇는다. 어느 창이 무엇을 보는지 알고, 보이는 창에만, 바뀐 것만 보낸다.
// watch가 없으면(기능 꺼짐) 아무것도 하지 않는다. Electron을 가져오지 않는다
import { EVENTS, INVOKE } from '../../shared/bridge/bridge'
import type { BoardPlaces, ChangeResult, ComposeCheck, ComposeRun, ComposeStarted, PullRun, PullStarted, Resumed, ContainerChange, ContainersView, ContainersWatchKind, EnvOpened, ImageList, LogOpened, LogRequest, ReviveList, RunOpened, RunResult, RunSpec, SecretsAsk, SecretsOpened } from '../../shared/models/containers'
import type { Result } from '../../shared/models/result'
import { PROJECT } from '../commands/containers/common/compose'
import { boardPlacesOf, type BoardPlacesStore } from '../store/boardPlaces'
import type { Redeploys } from '../containers/redeploys'
import type { Pulls } from '../containers/pulls'
import type { Revive } from '../containers/revive'
import { dirOf } from '../containers/reviveList'
import { IMAGE_REF } from '../../shared/rules/imageRef'
import { canBringUp } from '../../shared/rules/composeNames'
import { CHANGES } from '../commands/containers/common/change'
import { containerBoardPlacesMax, containerNameMaxChars, containerPathMaxChars as pathMaxChars } from '../config/containers'
import { sudoPasswordMaxChars } from '../config/serverFiles'
import { runCommandMaxChars, runEnvMax, runEnvValueMaxChars, runMountsMax, runNameMaxChars, runNetworksMax, runPortsMax } from '../../shared/config/limits'
import type { EnvViews } from '../containers/envViews'
import type { LogStreams } from '../containers/logStreams'
import type { ContainersWatch } from '../containers/watch'
import { createAsks } from './asks'
import { isContainerId, isId } from './validate'

export interface ContainerViewDeps {
  containers: () => ContainersWatch | undefined
  servers: () => string[]
  /** 창이 화면에 보인다(숨기거나 접지 않았다) */
  visible: (owner: number) => boolean
  send: (owner: number, channel: string, payload: unknown) => void
  logs?: () => LogStreams | undefined
  env?: () => EnvViews | undefined
  redeploys?: () => Redeploys | undefined
  pulls?: () => Pulls | undefined
  revive?: () => Revive | undefined
  places?: () => BoardPlacesStore | undefined
  /** 보이는 로그를 받는 폴더에 저장하고 파일 이름을 돌려준다 */
  save?: (container: string, text: string) => Promise<string>
}

/** 화면이 갖는 줄(5000)이 모두 가장 길어도 들어간다 */
const SAVE_MAX_CHARS = 25_000_000
const isKey = (key: unknown): key is number => typeof key === 'number' && Number.isSafeInteger(key) && key > 0

function logRequest(value: unknown): LogRequest | undefined {
  const { key, follow, since } = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<keyof LogRequest, unknown>>
  if (!isKey(key) || typeof follow !== 'boolean') return undefined
  if (since === undefined) return { key, follow }
  return typeof since === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/.test(since) ? { key, follow, since } : undefined
}

const isProject = (value: unknown): value is string => typeof value === 'string' && value.length <= containerNameMaxChars && PROJECT.test(value)

const isAt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** 파일 트리가 아는 경로: 절대 경로이고 제어 글자가 없는 compose 파일의 이름 */
const isComposePath = (value: unknown): value is string => typeof value === 'string' && value.length <= pathMaxChars && value.startsWith('/') && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\ufffd]/.test(value) && canBringUp(value.slice(value.lastIndexOf('/') + 1))

const KINDS: readonly ContainersWatchKind[] = ['tab', 'summary']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** 모양과 크기만 본다. 안의 글은 checkRun이 본다 */
const text = (value: unknown, max = pathMaxChars): value is string => typeof value === 'string' && value.length <= max
const list = <T>(value: unknown, max: number, one: (row: Record<string, unknown>) => T | undefined): T[] | undefined => {
  if (!Array.isArray(value) || value.length > max) return undefined
  const made = value.map((row) => (isRecord(row) ? one(row) : undefined))
  return made.every((row) => row !== undefined) ? (made as T[]) : undefined
}

/** 화면이 보낸 칸을 아는 것만 옮겨 담는다 */
export function runSpec(value: unknown): RunSpec | undefined {
  if (!isRecord(value)) return undefined
  const { name, networks, restart, command } = value
  const ports = list(value['ports'], runPortsMax * 2, ({ host, container, proto, ip }) => (text(host, 10) && text(container, 10) && (proto === 'tcp' || proto === 'udp') && text(ip, 60) ? { host, container, proto: proto as 'tcp' | 'udp', ip } : undefined))
  const mounts = list(value['mounts'], runMountsMax * 2, ({ source, target, readonly }) => (text(source) && text(target) && typeof readonly === 'boolean' ? { source, target, readonly } : undefined))
  const env = list(value['env'], runEnvMax * 2, ({ name: key, value: v }) => (text(key, 200) && text(v, runEnvValueMaxChars + 1) ? { name: key, value: v } : undefined))
  if (!text(name, runNameMaxChars + 1) || !text(command, runCommandMaxChars + 1) || !text(restart, 20) || !Array.isArray(networks) || networks.length > runNetworksMax * 2 || !networks.every((one) => text(one, 200)) || !ports || !mounts || !env) return undefined
  return { name, ports, mounts, env, networks: networks as string[], restart: restart as RunSpec['restart'], command }
}

export function createContainerViews({ containers, servers, visible, send, logs, env, redeploys, pulls, revive, places, save }: ContainerViewDeps) {
  /** 재배포를 물은 창. 다른 화면에 있어도 끝난 것을 알려야 해서 보기와 따로 둔다 */
  const redeploying = new Set<number>()
  const asks = createAsks((id) => containers()?.cancel(id))
  /** 창 → "서버 id 종류" → 구독 */
  const watching = new Map<number, Map<string, { id: string; count: number; release: () => void }>>()
  /** 창 → 서버마다 마지막으로 보낸 것 */
  const sent = new Map<number, Map<string, string>>()
  const known = (id: unknown): id is string => isId(id) && servers().includes(id)
  const kindOf = (kind: unknown): kind is ContainersWatchKind => KINDS.includes(kind as ContainersWatchKind)
  const watched = (owner: number): Set<string> => new Set([...(watching.get(owner)?.values() ?? [])].map((entry) => entry.id))

  function remember(owner: number, id: string, view: ContainersView): boolean {
    const mine = sent.get(owner) ?? new Map<string, string>()
    sent.set(owner, mine)
    const text = JSON.stringify(view)
    if (mine.get(id) === text) return false
    mine.set(id, text)
    return true
  }

  function push(owner: number, id: string): void {
    const found = containers()
    if (!found || !visible(owner)) return
    const view = found.view(id)
    if (remember(owner, id, view)) send(owner, EVENTS.containersChanged, { id, view })
  }

  return {
    watch(owner: number, id: unknown, kind: unknown): ContainersView {
      const found = containers()
      if (!found || !known(id) || !kindOf(kind)) return {}
      const mine = watching.get(owner) ?? new Map<string, { id: string; count: number; release: () => void }>()
      watching.set(owner, mine)
      const key = `${id} ${kind}`
      const entry = mine.get(key)
      if (entry) entry.count++
      else mine.set(key, { id, count: 1, release: found.want(id, kind, () => visible(owner)) })
      const view = found.view(id)
      remember(owner, id, view)
      return view
    },

    unwatch(owner: number, id: unknown, kind: unknown): void {
      const mine = watching.get(owner)
      const key = `${String(id)} ${String(kind)}`
      const entry = isId(id) && kindOf(kind) ? mine?.get(key) : undefined
      if (!entry || --entry.count > 0) return
      entry.release()
      mine!.delete(key)
      if (!watched(owner).has(entry.id)) sent.get(owner)?.delete(entry.id)
    },

    /** 창이 새로 고쳐지거나 없어졌다 */
    closeOwner(owner: number): void {
      for (const { release } of watching.get(owner)?.values() ?? []) release()
      watching.delete(owner)
      sent.delete(owner)
      redeploying.delete(owner)
      logs?.()?.stop(owner)
      env?.()?.close(owner)
      asks.closeOwner(owner)
    },

    /** 창을 숨기거나 접었거나 다시 보인다 */
    visibility(owner: number): void {
      for (const id of watched(owner)) {
        containers()?.poke(id)
        // 가려진 동안 보내지 않은 것
        push(owner, id)
      }
    },

    changed(id: string): void {
      for (const owner of watching.keys()) if (watched(owner).has(id)) push(owner, id)
    },

    async refresh(id: unknown): Promise<void> {
      if (!known(id)) return
      logs?.()?.retry(id)
      await containers()?.refresh(id)
    },

    async remove(id: unknown, containerId: unknown): Promise<ChangeResult> {
      const found = containers()
      if (!found || !known(id) || !isContainerId(containerId)) return { state: 'failed' }
      return found.remove(id, containerId)
    },

    /** 창을 닫거나 새로 고쳐도 끝까지 한다 */
    async change(id: unknown, containerId: unknown, change: unknown): Promise<ChangeResult> {
      const found = containers()
      if (!found || !known(id) || !isContainerId(containerId) || typeof change !== 'string' || !Object.hasOwn(CHANGES, change)) return { state: 'failed' }
      return found.change(id, containerId, change as ContainerChange)
    },

    async composeCheck(owner: number, id: unknown, project: unknown): Promise<ComposeCheck> {
      const found = redeploys?.()
      if (!found || !known(id) || !isProject(project)) return { state: 'failed' }
      redeploying.add(owner)
      return found.check(id, project)
    },

    async composeCheckFile(owner: number, id: unknown, at: unknown): Promise<ComposeCheck> {
      const found = redeploys?.()
      const target = known(id) && isAt(at) ? revive?.()?.target(id, at) : undefined
      if (!found || !known(id) || !target) return { state: 'failed' }
      redeploying.add(owner)
      // 이름을 모르는 것은 찾은 파일이라 보통 파일이어야 한다
      return found.checkFile(id, { ...target, ...(target.project === undefined && { plain: true as const }) })
    },

    async composeCheckPath(owner: number, id: unknown, path: unknown): Promise<ComposeCheck> {
      const found = redeploys?.()
      if (!found || !known(id) || !isComposePath(path)) return { state: 'failed' }
      redeploying.add(owner)
      // 앞에 본 파일이면 그 이름과 env 파일로
      const seen = revive?.()?.entry(id, path)
      return found.checkFile(id, seen ?? { workingDir: dirOf(path), files: [path], envFiles: [], plain: true })
    },

    async composeStart(owner: number, id: unknown, project: unknown, ticket: unknown, options: unknown): Promise<ComposeStarted> {
      const found = redeploys?.()
      if (!found || !known(id) || !isProject(project) || typeof ticket !== 'string') return { state: 'failed' }
      redeploying.add(owner)
      const asked = options as { pull?: unknown; build?: unknown } | null | undefined
      return found.start(id, project, ticket, { pull: asked?.pull === true, build: asked?.build === true })
    },

    composeRun(owner: number, id: unknown, project: unknown): ComposeRun | undefined {
      if (!known(id) || !isProject(project)) return undefined
      redeploying.add(owner)
      return redeploys?.()?.run(id, project)
    },

    async composeResume(owner: number, id: unknown, project: unknown): Promise<Resumed> {
      const found = redeploys?.()
      if (!found || !known(id) || !isProject(project)) return { state: 'failed' }
      redeploying.add(owner)
      return found.resume(id, project)
    },

    async pullStart(owner: number, id: unknown, at: unknown): Promise<PullStarted> {
      // 이미지의 이름은 main이 번호로 안다
      const image = known(id) && isAt(at) ? revive?.()?.imageAt(id, at) : undefined
      const found = pulls?.()
      if (!found || !known(id) || image === undefined) return { state: 'failed' }
      redeploying.add(owner)
      return found.start(id, image)
    },

    pullList(owner: number, id: unknown): PullRun[] {
      if (!known(id)) return []
      redeploying.add(owner)
      return pulls?.()?.list(id) ?? []
    },

    async pullResume(owner: number, id: unknown, image: unknown): Promise<Resumed> {
      const found = pulls?.()
      if (!found || !known(id) || typeof image !== 'string' || !IMAGE_REF.test(image)) return { state: 'failed' }
      redeploying.add(owner)
      return found.resume(id, image)
    },

    pullChanged(id: string, run: PullRun): void {
      for (const owner of redeploying) send(owner, EVENTS.containersPull, { id, run })
    },

    composeDismiss(id: unknown, project: unknown): void {
      if (known(id) && isProject(project)) redeploys?.()?.dismiss(id, project)
    },

    composeChanged(id: string, run: ComposeRun): void {
      for (const owner of redeploying) send(owner, EVENTS.containersCompose, { id, run })
    },

    reviveList(id: unknown): ReviveList {
      return (known(id) && revive?.()?.list(id)) || { files: [], removed: [] }
    },

    async reviveImages(id: unknown): Promise<ImageList> {
      const found = revive?.()
      return found && known(id) ? found.images(id) : { state: 'failed', images: [], unnamed: 0 }
    },

    async reviveForm(id: unknown, at: unknown, again?: unknown): Promise<RunOpened> {
      const found = revive?.()
      return found && known(id) && isAt(at) ? found.form(id, at, again === true) : { state: 'failed' }
    },

    /** 창을 닫아도 끝까지 한다 */
    async reviveRun(id: unknown, at: unknown, spec: unknown, again?: unknown): Promise<RunResult> {
      const found = revive?.()
      const asked = runSpec(spec)
      return found && known(id) && isAt(at) && asked ? found.start(id, at, asked, again === true) : { state: 'failed' }
    },

    async reviveFind(id: unknown): Promise<ReviveList> {
      const found = revive?.()
      return found && known(id) ? found.find(id) : { files: [], removed: [], searched: 'failed' }
    },

    async reviveForget(id: unknown, at: unknown, service: unknown): Promise<void> {
      if (!known(id) || !isAt(at) || (service !== undefined && (typeof service !== 'string' || service.length > containerNameMaxChars))) return
      await revive?.()?.forget(id, at, service)
    },

    boardPlaces(id: unknown): BoardPlaces {
      const server = known(id) ? containers()?.serverKey(id) : undefined
      return (server !== undefined && places?.()?.load(id as string, server)) || { areas: {}, cards: {} }
    },

    async saveBoardPlaces(id: unknown, value: unknown): Promise<void> {
      const server = known(id) ? containers()?.serverKey(id) : undefined
      const next = value === null ? null : boardPlacesOf(value, containerBoardPlacesMax)
      if (server !== undefined && next !== undefined) await places?.()?.save(id as string, server, next)
    },

    // 줄바꿈이 있으면 sudo에는 앞의 것만 가고 남은 것이 다음 입력이 된다
    unlock(owner: number, id: unknown, password: unknown) {
      const found = containers()
      return found && known(id) && typeof password === 'string' && password.length > 0 && password.length <= sudoPasswordMaxChars && !/[\r\n\0]/.test(password)
        ? asks
            .track(owner, id, () => found.unlock(id, Buffer.from(password, 'utf8')))
            .then((result) => {
              // 비밀번호 한 번으로 그 서버에서 기다리던 일을 모두 이어 본다
              if (result.ok) {
                redeploys?.()?.unlocked(id)
                pulls?.()?.unlocked(id)
              }
              return result
            })
        : { ok: false as const, code: 'failed', message: '할 수 없어요' }
    },

    cancel(id: unknown): void {
      if (known(id)) containers()?.cancel(id)
    },

    async openLog(owner: number, id: unknown, containerId: unknown, request: unknown): Promise<LogOpened> {
      const streams = logs?.()
      const asked = logRequest(request)
      if (!streams || !known(id) || !isContainerId(containerId) || !asked || !visible(owner)) return { state: 'failed', why: 'failed' }
      return streams.open(owner, id, containerId, asked, () => visible(owner))
    },

    ackLog(owner: number, key: unknown): void {
      if (isKey(key)) logs?.()?.ack(owner, key)
    },

    closeLog(owner: number, key: unknown): void {
      if (isKey(key)) logs?.()?.stop(owner, key)
    },

    /** 파일 이름의 컨테이너 이름은 main이 읽어 둔 것으로 */
    async saveLog(id: unknown, containerId: unknown, text: unknown): Promise<Result<string>> {
      const name = known(id) ? containers()?.view(id).containers?.find((c) => c.id === containerId)?.name : undefined
      if (!save || name === undefined || typeof text !== 'string' || text.length === 0 || text.length > SAVE_MAX_CHARS) return { ok: false, code: 'failed', message: '저장할 수 없어요' }
      try {
        return { ok: true, value: await save(name.slice(0, containerNameMaxChars), text) }
      } catch {
        return { ok: false, code: 'failed', message: '다운로드 폴더에 저장하지 못했어요. 설정에서 폴더를 확인해 주세요' }
      }
    },

    async openEnv(owner: number, id: unknown, containerId: unknown): Promise<EnvOpened> {
      const views = env?.()
      return views && known(id) && isContainerId(containerId) && visible(owner) ? views.open(owner, id, containerId) : { state: 'failed', why: 'failed' }
    },

    revealEnv(owner: number, id: unknown, containerId: unknown, at: unknown): string | undefined {
      return known(id) && isContainerId(containerId) && typeof at === 'number' && Number.isSafeInteger(at) && visible(owner) ? env?.()?.reveal(owner, id, containerId, at) : undefined
    },

    /** 화면 잠금·잠자기: 칸에 적은 값을 지우게 */
    locked(): void {
      for (const owner of watching.keys()) send(owner, EVENTS.containersLocked, undefined)
    },

    closeEnv(owner: number): void {
      env?.()?.close(owner)
    },

    async askSecrets(owner: number, id: unknown, containerId: unknown): Promise<SecretsAsk> {
      const views = env?.()
      return views && known(id) && isContainerId(containerId) && visible(owner) ? views.ask(owner, id, containerId) : 'failed'
    },

    /** password는 비밀번호 창에서 온 것. 없으면 확인 창에서 누른 것이고, main이 그래도 되는 서버인지 본다 */
    async unlockSecrets(owner: number, id: unknown, containerId: unknown, password: unknown): Promise<SecretsOpened> {
      const views = env?.()
      const typed = typeof password === 'string' && password.length > 0 && password.length <= sudoPasswordMaxChars && !/[\r\n\0]/.test(password)
      if (!views || !known(id) || !isContainerId(containerId) || !visible(owner) || (password !== undefined && !typed)) return { state: 'failed', message: '할 수 없어요' }
      const bytes = typed ? Buffer.from(password as string, 'utf8') : undefined
      try {
        return await views.unlock(owner, id, containerId, bytes)
      } finally {
        bytes?.fill(0)
      }
    },

    cancelSecrets(owner: number): void {
      env?.()?.cancel(owner)
    }
  }
}

export type ContainerViews = ReturnType<typeof createContainerViews>

/** ipcMain에 올리는 모양 */
export const containerChannels = (views: ContainerViews, owner: number) =>
  ({
    [INVOKE.containersWatch]: (id: unknown, kind: unknown) => views.watch(owner, id, kind),
    [INVOKE.containersUnwatch]: (id: unknown, kind: unknown) => views.unwatch(owner, id, kind),
    [INVOKE.containersRefresh]: (id: unknown) => views.refresh(id),
    [INVOKE.containersUnlock]: (id: unknown, password: unknown) => views.unlock(owner, id, password),
    [INVOKE.containersCancel]: (id: unknown) => views.cancel(id),
    [INVOKE.containersChange]: (id: unknown, containerId: unknown, change: unknown) => views.change(id, containerId, change),
    [INVOKE.containersRemove]: (id: unknown, containerId: unknown) => views.remove(id, containerId),
    [INVOKE.containersComposeCheck]: (id: unknown, project: unknown) => views.composeCheck(owner, id, project),
    [INVOKE.containersComposeCheckFile]: (id: unknown, at: unknown) => views.composeCheckFile(owner, id, at),
    [INVOKE.containersComposeCheckPath]: (id: unknown, path: unknown) => views.composeCheckPath(owner, id, path),
    [INVOKE.containersComposeStart]: (id: unknown, project: unknown, ticket: unknown, options: unknown) => views.composeStart(owner, id, project, ticket, options),
    [INVOKE.containersComposeResume]: (id: unknown, project: unknown) => views.composeResume(owner, id, project),
    [INVOKE.containersPullStart]: (id: unknown, at: unknown) => views.pullStart(owner, id, at),
    [INVOKE.containersPullList]: (id: unknown) => views.pullList(owner, id),
    [INVOKE.containersPullResume]: (id: unknown, image: unknown) => views.pullResume(owner, id, image),
    [INVOKE.containersComposeRun]: (id: unknown, project: unknown) => views.composeRun(owner, id, project),
    [INVOKE.containersComposeDismiss]: (id: unknown, project: unknown) => views.composeDismiss(id, project),
    [INVOKE.containersBoardLoad]: (id: unknown) => views.boardPlaces(id),
    [INVOKE.containersBoardSave]: (id: unknown, value: unknown) => views.saveBoardPlaces(id, value),
    [INVOKE.containersReviveList]: (id: unknown) => views.reviveList(id),
    [INVOKE.containersReviveFind]: (id: unknown) => views.reviveFind(id),
    [INVOKE.containersReviveImages]: (id: unknown) => views.reviveImages(id),
    [INVOKE.containersReviveForm]: (id: unknown, at: unknown, again: unknown) => views.reviveForm(id, at, again),
    [INVOKE.containersReviveRun]: (id: unknown, at: unknown, spec: unknown, again: unknown) => views.reviveRun(id, at, spec, again),
    [INVOKE.containersReviveForget]: (id: unknown, at: unknown, service: unknown) => views.reviveForget(id, at, service),
    [INVOKE.containersLogOpen]: (id: unknown, containerId: unknown, request: unknown) => views.openLog(owner, id, containerId, request),
    [INVOKE.containersLogAck]: (key: unknown) => views.ackLog(owner, key),
    [INVOKE.containersLogClose]: (key: unknown) => views.closeLog(owner, key),
    [INVOKE.containersLogSave]: (id: unknown, containerId: unknown, text: unknown) => views.saveLog(id, containerId, text),
    [INVOKE.containersEnvOpen]: (id: unknown, containerId: unknown) => views.openEnv(owner, id, containerId),
    [INVOKE.containersEnvReveal]: (id: unknown, containerId: unknown, at: unknown) => views.revealEnv(owner, id, containerId, at),
    [INVOKE.containersEnvClose]: () => views.closeEnv(owner),
    [INVOKE.containersSecretsAsk]: (id: unknown, containerId: unknown) => views.askSecrets(owner, id, containerId),
    [INVOKE.containersSecretsUnlock]: (id: unknown, containerId: unknown, password: unknown) => views.unlockSecrets(owner, id, containerId, password),
    [INVOKE.containersSecretsCancel]: () => views.cancelSecrets(owner)
  }) satisfies Record<string, (...args: never[]) => unknown>

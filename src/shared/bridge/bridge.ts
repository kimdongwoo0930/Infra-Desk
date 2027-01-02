// preload가 화면에 여는 것. Node나 브라우저 API를 쓰지 않는다
import type { UpOptions } from '../rules/upOptions'
import type { DataUsage, Problem } from '../models/app'
import type { ConnectionCheck } from '../models/check'
import type { FileList, FileState, OpenedFile, PasteLook, PasteMode, Removed, RemoveCount, RemoveLook, Renamed, SaveOutcome, SudoAsks } from '../models/files'
import type { SshConfigList, TailscaleList, TailscaleOpener } from '../models/importFrom'
import type { KeyInput, KeyInspection, KeyRemoveResult, SshKey } from '../models/keys'
import type { DeepPartial, Result, ServerRemoved, Unsubscribe } from '../models/result'
import type { Server, ServerDraft, ServerGroup } from '../models/server'
import type { Settings } from '../models/settings'
import type { ServerInfo, ServerStatus } from '../models/status'
import type { BoardPlaces, ChangeResult, ComposeCheck, ComposeRun, ComposeStarted, PullRun, PullStarted, Resumed, ContainerChange, ContainersView, ContainersWatchKind, EnvCleared, EnvOpened, ImageList, RunOpened, RunResult, RunSpec, LogBatch, LogOpened, LogRequest, ReviveList, SecretsAsk, SecretsOpened } from '../models/containers'
import type { HistoryRange, HomeCard, MonitoringHistory, ServerOverview, ServerSummary } from '../models/overview'
import type { LeftoverNotice, TerminalEvent, TerminalInfo, TerminalStart } from '../models/terminal'
import type { TransferBridge } from '../models/transfer'
import type { RestoredScreen, ScreenLayout } from '../models/screen'
import type { MenuCommand } from './menu'
import type { QuitAnswer, QuitBridge, QuitReason } from './quit'
import type { Os } from '../config/os'

export type ThemeName = 'dark' | 'light'

export const IPC = {
  setTheme: 'theme:set',
  initialTheme: 'theme:initial',
  copyText: 'clipboard:write-text',
  menuCommand: 'menu:command',
  /** 화면이 main에: 저장 안 한 파일의 이름 */
  unsaved: 'window:unsaved',
  /** main이 화면에: 끄거나 닫아도 되는지 */
  quitAsk: 'window:quit-ask',
  quitAnswer: 'window:quit-answer',
  /** 화면이 main에: 화면 전체의 확대·축소·원래 크기 */
  zoom: 'window:zoom',
  /** 화면이 main에: 포커스가 있는 곳에 복사·붙여넣기 */
  edit: 'window:edit',
  /** main이 화면에: 창이 전체 화면인지 */
  fullScreen: 'window:full-screen',
  /** 화면이 main에: 읽어 둔 서버의 값. 첫 그림 전에 필요해서 동기로 */
  overviewNow: 'overview:now'
} as const

/** 화면이 부르고 main이 답하는 것. 여기 있는 채널만 열려 있다 */
export const INVOKE = {
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsImportLegacy: 'settings:import-legacy',
  serversList: 'servers:list',
  serversSave: 'servers:save',
  serversUpdate: 'servers:update',
  serversMove: 'servers:move',
  serversRemove: 'servers:remove',
  serversStatuses: 'servers:statuses',
  serversInfos: 'servers:infos',
  serversRecheck: 'servers:recheck',
  checkStart: 'check:start',
  checkStartSaved: 'check:start-saved',
  checkStartEdit: 'check:start-edit',
  checkTrust: 'check:trust',
  checkAnswer: 'check:answer',
  checkOpenLogin: 'check:open-login',
  checkTrustChangedKey: 'check:trust-changed-key',
  checkCancel: 'check:cancel',
  groupsList: 'groups:list',
  groupsCreate: 'groups:create',
  groupsRename: 'groups:rename',
  groupsRemove: 'groups:remove',
  groupsSetCollapsed: 'groups:set-collapsed',
  keysList: 'keys:list',
  keysInspect: 'keys:inspect',
  keysAdd: 'keys:add',
  keysCancelAdd: 'keys:cancel-add',
  keysPickFile: 'keys:pick-file',
  keysRename: 'keys:rename',
  keysRemove: 'keys:remove',
  dataUsage: 'data:usage',
  dataClearSecrets: 'data:clear-secrets',
  dataClearMonitoring: 'data:clear-monitoring',
  overviewWatch: 'overview:watch',
  overviewUnwatch: 'overview:unwatch',
  overviewSummaries: 'overview:summaries',
  homeWatch: 'overview:home-watch',
  homeUnwatch: 'overview:home-unwatch',
  overviewPortNames: 'overview:port-names',
  overviewPortUnlock: 'overview:port-unlock',
  overviewPortCancel: 'overview:port-cancel',
  monitoringWatch: 'monitoring:watch',
  monitoringUnwatch: 'monitoring:unwatch',
  monitoringHistory: 'monitoring:history',
  containersWatch: 'containers:watch',
  containersUnwatch: 'containers:unwatch',
  containersRefresh: 'containers:refresh',
  containersUnlock: 'containers:unlock',
  containersCancel: 'containers:cancel',
  containersLogOpen: 'containers:log-open',
  containersLogAck: 'containers:log-ack',
  containersLogClose: 'containers:log-close',
  containersLogSave: 'containers:log-save',
  containersEnvOpen: 'containers:env-open',
  containersEnvReveal: 'containers:env-reveal',
  containersEnvClose: 'containers:env-close',
  containersSecretsAsk: 'containers:secrets-ask',
  containersSecretsUnlock: 'containers:secrets-unlock',
  containersSecretsCancel: 'containers:secrets-cancel',
  containersChange: 'containers:change',
  containersRemove: 'containers:remove',
  containersComposeCheck: 'containers:compose-check',
  containersComposeStart: 'containers:compose-start',
  containersComposeRun: 'containers:compose-run',
  containersComposeResume: 'containers:compose-resume',
  containersPullStart: 'containers:pull-start',
  containersPullList: 'containers:pull-list',
  containersPullResume: 'containers:pull-resume',
  containersComposeDismiss: 'containers:compose-dismiss',
  containersComposeCheckFile: 'containers:compose-check-file',
  containersComposeCheckPath: 'containers:compose-check-path',
  containersReviveList: 'containers:revive-list',
  containersReviveFind: 'containers:revive-find',
  containersReviveForget: 'containers:revive-forget',
  containersBoardLoad: 'containers:board-load',
  containersBoardSave: 'containers:board-save',
  containersReviveImages: 'containers:revive-images',
  containersReviveForm: 'containers:revive-form',
  containersReviveRun: 'containers:revive-run',
  dataOpenFolder: 'data:open-folder',
  problemsTake: 'problems:take',
  importSshConfig: 'import:ssh-config',
  importTailscale: 'import:tailscale',
  tailscaleOpener: 'tailscale:opener',
  tailscaleOpen: 'tailscale:open',
  terminalCreate: 'terminal:create',
  terminalStart: 'terminal:start',
  terminalWrite: 'terminal:write',
  terminalResize: 'terminal:resize',
  terminalAck: 'terminal:ack',
  terminalClear: 'terminal:clear',
  terminalInstall: 'terminal:install',
  terminalClose: 'terminal:close',
  terminalForget: 'terminal:forget',
  filesHome: 'files:home',
  filesList: 'files:list',
  filesRead: 'files:read',
  filesSave: 'files:save',
  filesCheck: 'files:check',
  filesSettle: 'files:settle',
  filesProgress: 'files:progress',
  filesDrop: 'files:drop',
  filesSudoAsks: 'files:sudoAsks',
  filesUnlock: 'files:unlock',
  filesUnlockCancel: 'files:unlockCancel',
  filesCreate: 'files:create',
  filesRename: 'files:rename',
  filesRemoveLook: 'files:removeLook',
  filesRemoveCount: 'files:removeCount',
  filesRemoveDrop: 'files:removeDrop',
  filesRemove: 'files:remove',
  filesPasteLook: 'files:pasteLook',
  filesPaste: 'files:paste',
  filesPasteCancel: 'files:pasteCancel',
  transfersLook: 'transfers:look',
  transfersLookUpload: 'transfers:lookUpload',
  transfersPickUpload: 'transfers:pickUpload',
  transfersLookCancel: 'transfers:lookCancel',
  transfersStart: 'transfers:start',
  transfersCheckName: 'transfers:checkName',
  transfersList: 'transfers:list',
  transfersTakeRestored: 'transfers:takeRestored',
  transfersRemove: 'transfers:remove',
  transfersCancel: 'transfers:cancel',
  transfersCancelAll: 'transfers:cancelAll',
  transfersResume: 'transfers:resume',
  transfersLookAsAdmin: 'transfers:lookAsAdmin',
  transfersResumeAll: 'transfers:resumeAll',
  transfersClearDone: 'transfers:clearDone',
  transfersReveal: 'transfers:reveal',
  transfersPickFolder: 'transfers:pickFolder',
  quitState: 'quit:state',
  quitStop: 'quit:stop',
  screenRestore: 'screen:restore',
  screenSave: 'screen:save',
  screenOpening: 'screen:opening',
  screenMarkNotice: 'screen:mark-notice',
  leftoversList: 'terminal:leftovers',
  leftoversEnd: 'terminal:leftovers-end'
} as const

export type InvokeChannel = (typeof INVOKE)[keyof typeof INVOKE]

/** main이 화면에 알리는 것 */
export const EVENTS = {
  dataChanged: 'data:changed',
  overviewChanged: 'overview:changed',
  summaryChanged: 'overview:summary-changed',
  cardChanged: 'overview:card-changed',
  containersChanged: 'containers:changed',
  containersLog: 'containers:log',
  containersCompose: 'containers:compose',
  containersPull: 'containers:pull',
  containersLocked: 'containers:locked',
  containersEnvCleared: 'containers:env-cleared',
  settingsChanged: 'settings:changed',
  problemsChanged: 'problems:changed',
  /** 그 확인을 시작한 창에만 */
  checkChanged: 'check:changed',
  statusesChanged: 'servers:statuses-changed',
  infosChanged: 'servers:infos-changed',
  /** 이 컴퓨터의 Tailscale이 켜지거나 꺼졌다 */
  tailscaleChanged: 'tailscale:changed',
  /** 그 터미널을 연 창에만 */
  terminal: 'terminal:event',
  /** 남아 있는 터미널의 알림 전부 */
  leftoversChanged: 'leftovers:changed',
  transfersChanged: 'transfers:changed',
  transfersPicked: 'transfers:picked',
  /** 끄려고 기다리는 것이 바뀌었다. 값은 state()로 읽는다 */
  quitChanged: 'quit:changed'
} as const

/** main의 저장소를 읽고 바꾼다. 비밀값을 돌려주는 함수는 없다 */
export interface DataBridge {
  settings: {
    get(): Promise<Settings>
    update(patch: DeepPartial<Settings>): Promise<Settings>
    /** 화면(localStorage)에 있던 설정 글을 처음 한 번 옮긴다. 화면이 치워도 되면 true */
    importLegacy(text: string): Promise<boolean>
    onChanged(cb: (settings: Settings) => void): Unsubscribe
  }
  servers: {
    list(): Promise<Server[]>
    /** checkId가 있으면 main의 확인 기록에서 지문을 붙인다 */
    save(draft: ServerDraft, checkId?: string): Promise<Result<Server>>
    /** 편집한 서버를 저장한다. draft.password는 새로 적었을 때만. checkId는 startEdit의 것 */
    update(serverId: string, draft: ServerDraft, checkId?: string): Promise<Result<Server>>
    move(id: string, groupId: string, order: number): Promise<Result<void>>
    remove(id: string): Promise<Result<ServerRemoved | void>>
    /** 저장한 서버의 지금 상태. 메모리에만 있다 */
    statuses(): Promise<Record<string, ServerStatus>>
    onStatuses(cb: (all: Record<string, ServerStatus>) => void): Unsubscribe
    /** 연결할 때 읽은 서버 정보. 메모리에만 있다 */
    infos(): Promise<Record<string, ServerInfo>>
    onInfos(cb: (all: Record<string, ServerInfo>) => void): Unsubscribe
    /** 묻지 않는 연결을 한 번 해 본다 */
    recheck(id: string): Promise<void>
  }
  /** 연결 확인은 main이 갖는다. 화면은 확인 번호로만 부른다 */
  check: {
    start(draft: ServerDraft): Promise<Result<string>>
    startSaved(serverId: string, askPassword: boolean): Promise<Result<string>>
    /** 편집 중인 값으로 확인한다. 지금의 연결과 상태는 그대로 둔다 */
    startEdit(serverId: string, draft: ServerDraft): Promise<Result<string>>
    trust(checkId: string): Promise<void>
    answer(checkId: string, value: string, remember: boolean): Promise<void>
    openLogin(checkId: string): Promise<void>
    trustChangedKey(checkId: string, fingerprint: string): Promise<Result<string>>
    cancel(checkId: string): Promise<void>
    onChanged(cb: (check: ConnectionCheck) => void): Unsubscribe
  }
  groups: {
    list(): Promise<ServerGroup[]>
    create(name: string): Promise<Result<ServerGroup>>
    rename(id: string, name: string): Promise<Result<void>>
    remove(id: string): Promise<Result<void>>
    setCollapsed(id: string, collapsed: boolean): Promise<Result<void>>
  }
  keys: {
    list(): Promise<SshKey[]>
    inspect(path: string): Promise<Result<KeyInspection>>
    add(input: KeyInput): Promise<Result<SshKey>>
    cancelAdd(): Promise<void>
    pickFile(): Promise<string | null>
    rename(keyId: string, name: string): Promise<Result<SshKey>>
    /** 목록에서만 뺀다. 키 파일은 그대로 */
    remove(keyId: string): Promise<KeyRemoveResult>
  }
  data: {
    usage(): Promise<DataUsage>
    clearSecrets(): Promise<Result<void>>
    clearMonitoring(): Promise<Result<void>>
    /** 데이터 폴더만 연다. 경로를 받지 않는다 */
    openFolder(): Promise<Result<void>>
  }
  problems: {
    /** 쌓인 것을 가져가고 비운다 */
    take(): Promise<Problem[]>
    onChanged(cb: () => void): Unsubscribe
  }
  /** 다른 곳에 적어 둔 서버를 읽는다 */
  importFrom: {
    /** ~/.ssh/config만 읽는다. 경로를 받지 않는다. 읽어 보여준 키·agent 경로만 뒤에 확인과 저장에서 받는다 */
    sshConfig(): Promise<Result<SshConfigList>>
    /** `tailscale status`를 읽는다. 아무것도 받지 않는다 */
    tailscale(): Promise<TailscaleList>
    onTailscaleChanged(cb: () => void): Unsubscribe
    tailscaleOpener(): Promise<TailscaleOpener>
    /** 설치된 자리의 Tailscale 앱만 연다. 아무것도 받지 않는다 */
    openTailscale(): Promise<Result<void>>
  }
  /** 서버·그룹·키 목록이 바뀌면 */
  onDataChanged(cb: () => void): Unsubscribe
}

/** 서버의 파일. 경로는 main이 정리한다 */
export interface FilesBridge {
  home(serverId: string): Promise<Result<string>>
  list(serverId: string, path: string): Promise<Result<FileList>>
  read(serverId: string, path: string): Promise<Result<OpenedFile>>
  save(serverId: string, path: string, ticket: number, text: string, asAdmin?: boolean): Promise<Result<SaveOutcome>>
  sudoAsks(serverId: string, path?: string, folder?: boolean): Promise<Result<SudoAsks>>
  unlock(serverId: string, password: string): Promise<Result<true>>
  unlockCancel(serverId: string): Promise<void>
  settle(serverId: string, path: string): Promise<SaveOutcome | null>
  check(serverId: string, path: string): Promise<FileState | null>
  progress(serverId: string, path: string): Promise<{ got: number; total: number } | null>
  drop(serverId: string, path: string): Promise<void>
  /** 만든 것의 경로를 돌려준다 */
  create(serverId: string, folder: string, name: string, kind: 'file' | 'dir', asAdmin?: boolean): Promise<Result<string>>
  rename(serverId: string, path: string, name: string, asAdmin?: boolean): Promise<Result<Renamed>>
  /** 지우기 전에 본다. 지우는 길은 여기서 받은 번호뿐이다 */
  removeLook(serverId: string, paths: string[], asAdmin?: boolean): Promise<Result<RemoveLook>>
  removeCount(serverId: string, ticket: number): Promise<Result<RemoveCount>>
  removeDrop(serverId: string): Promise<void>
  remove(serverId: string, ticket: number): Promise<Result<Removed>>
  pasteLook(serverId: string, sources: string[], folder: string, asAdmin?: boolean): Promise<Result<PasteLook[]>>
  /** 하나를 붙여넣고 그 경로를 돌려준다 */
  /** name: 'rename'에서 사용자가 적은 이름. 없으면 번호를 붙인다 */
  paste(serverId: string, source: string, folder: string, mode: PasteMode, asAdmin?: boolean, name?: string): Promise<Result<string>>
  pasteCancel(serverId: string): Promise<void>
}

/** 셸에서 오간 글은 화면과 main 사이를 지나가기만 한다. 번호는 main이 만든다 */
export interface TerminalBridge {
  /** 없는 서버이거나 터미널이 너무 많으면 undefined */
  create(serverId: string, cols: number, rows: number, from?: TerminalFrom): Promise<TerminalInfo | undefined>
  /** 채널이 없는 탭을 ×했다 */
  forget(serverId: string, tab: number): Promise<void>
  start(id: string): Promise<TerminalStart>
  write(id: string, text: string): Promise<boolean>
  resize(id: string, cols: number, rows: number): Promise<void>
  clear(id: string): Promise<void>
  install(id: string): Promise<boolean>
  /** 화면이 그린 바이트 수 */
  ack(id: string, bytes: number): Promise<void>
  close(id: string): Promise<void>
  onEvent(cb: (event: TerminalEvent) => void): Unsubscribe
}

/** 어느 탭을 여는지. key는 남은 터미널 알림에 있던 번호, restored는 앱이 되살린 탭 */
export interface TerminalFrom {
  tab: number
  key?: string
  restored?: boolean
  /** 셸이 열리면 그 파일의 tail -f를 넣는다(Enter 없이). 명령은 main이 만든다 */
  tail?: { path: string; admin: boolean }
  /** 컨테이너 번호. 주면 그 컨테이너 안의 셸 */
  container?: string
}

/** 다시 켜면 이어갈 화면 */
export interface ScreenBridge {
  restore(): Promise<RestoredScreen>
  save(layout: ScreenLayout): Promise<void>
  /** 파일을 그리기 시작할 때 true, 살아 있는 것을 보면 false */
  opening(key: string, on: boolean): Promise<void>
  /** '"인터넷에서 받음" 표시를 붙였어요'를 띄워도 되는지. 한 번만 true */
  claimMarkNotice(): Promise<boolean>
}

/** 서버에 남아 아직 돌고 있는 터미널. 세션 이름은 화면에 오지 않는다 */
export interface MonitoringBridge {
  /** 지금 읽어 둔 것. 기다리지 않고 답한다 */
  now(serverId: string): ServerOverview | null
  watch(serverId: string): Promise<void>
  unwatch(serverId: string): Promise<void>
  /** 모니터링 탭이 보는 동안. 값은 onOverview로 온다. 열린 포트는 읽지 않는다 */
  watchTab(serverId: string): Promise<void>
  unwatchTab(serverId: string): Promise<void>
  summaries(): Promise<Record<string, ServerSummary>>
  /** 홈의 카드를 보는 동안 바뀐 것을 받는다. 돌려주는 것은 지금 쥔 것 */
  watchHome(): Promise<Record<string, HomeCard>>
  unwatchHome(): Promise<void>
  onCard(cb: (changed: { id: string; card: HomeCard }) => void): Unsubscribe
  history(serverId: string, range: HistoryRange): Promise<MonitoringHistory>
  /** 열린 포트의 [이름 보기]. 묻지 않고 할 수 있으면 하고 'done', 비밀번호를 받아야 하면 'password' */
  portNames(serverId: string): Promise<Result<'done' | 'password'>>
  portUnlock(serverId: string, password: string): Promise<Result<true>>
  portCancel(serverId: string): Promise<void>
  onOverview(cb: (changed: { id: string; overview: ServerOverview }) => void): Unsubscribe
  onSummary(cb: (changed: { id: string; summary: ServerSummary | null }) => void): Unsubscribe
}

export interface ContainersBridge {
  /** 보기 시작. 지금 읽어 둔 것을 돌려주고, 바뀌면 onChanged로 온다 */
  watch(serverId: string, kind: ContainersWatchKind): Promise<ContainersView>
  unwatch(serverId: string, kind: ContainersWatchKind): Promise<void>
  /** [다시 확인] */
  refresh(serverId: string): Promise<void>
  /** 관리자 권한으로 읽기. 비밀번호는 main이 sudo에만 준다 */
  unlock(serverId: string, password: string): Promise<Result<ContainersView>>
  cancel(serverId: string): Promise<void>
  onChanged(cb: (changed: { id: string; view: ContainersView }) => void): Unsubscribe
  /** 로그를 연다. 창마다 하나라 앞의 것은 닫힌다. 글은 onLog로 온다 */
  /** main이 환경변수의 값을 지웠다(끊김, 잠금, 잠자기, 정한 시간, 서버의 바뀜) */
  onEnvCleared(cb: (cleared: EnvCleared) => void): Unsubscribe
  openLog(serverId: string, containerId: string, request: LogRequest): Promise<LogOpened>
  /** 묶음 하나를 받았다 */
  ackLog(key: number): Promise<void>
  closeLog(key: number): Promise<void>
  onLog(cb: (batch: LogBatch) => void): Unsubscribe
  /** 받는 폴더에 저장. 돌려주는 것은 파일 이름 */
  saveLog(serverId: string, containerId: string, text: string): Promise<Result<string>>
  openEnv(serverId: string, containerId: string): Promise<EnvOpened>
  /** 눈 단추를 누르고 있는 동안만 */
  revealEnv(serverId: string, containerId: string, at: number): Promise<string | undefined>
  closeEnv(): Promise<void>
  /** 잠긴 값을 보기 전에 무엇을 물을지. openEnv로 연 컨테이너만 */
  askSecrets(serverId: string, containerId: string): Promise<SecretsAsk>
  /** 확인하고 잠긴 줄을 연다. 값은 revealEnv로 하나씩. password는 main이 sudo에만 주고 기억하지 않는다 */
  unlockSecrets(serverId: string, containerId: string, password?: string): Promise<SecretsOpened>
  cancelSecrets(): Promise<void>
  /** compose 재배포: 라벨을 다시 읽고 무엇이 바뀌는지 본다 */
  composeCheck(serverId: string, project: string): Promise<ComposeCheck>
  /** [다시 켜기]의 줄(번호)로 띄울 계획을 만든다. 경로는 보내지 않는다 */
  composeCheckFile(serverId: string, at: number): Promise<ComposeCheck>
  /** 파일 트리의 [compose로 띄우기]. 경로는 main이 다시 확인한다 */
  composeCheckPath(serverId: string, path: string): Promise<ComposeCheck>
  /** 방금 확인한 것을 돌린다 */
  composeStart(serverId: string, project: string, ticket: string, options: UpOptions): Promise<ComposeStarted>
  composeResume(serverId: string, project: string): Promise<Resumed>
  pullStart(serverId: string, at: number): Promise<PullStarted>
  pullList(serverId: string): Promise<PullRun[]>
  pullResume(serverId: string, image: string): Promise<Resumed>
  onPull(cb: (changed: { id: string; run: PullRun }) => void): Unsubscribe
  composeRun(serverId: string, project: string): Promise<ComposeRun | undefined>
  /** 끝난 결과를 닫는다 */
  composeDismiss(serverId: string, project: string): Promise<void>
  onCompose(cb: (changed: { id: string; run: ComposeRun }) => void): Unsubscribe
  /** [다시 켜기]의 목록. 찾지 않고 아는 것만 */
  reviveList(serverId: string): Promise<ReviveList>
  /** 서버에서 compose 파일을 찾아 돌려준다 */
  reviveFind(serverId: string): Promise<ReviveList>
  /** [목록에서 삭제]. service를 주면 지운 컨테이너의 줄 */
  reviveForget(serverId: string, at: number, service?: string): Promise<void>
  boardPlaces(serverId: string): Promise<BoardPlaces>
  /** null은 [자동 배치] */
  saveBoardPlaces(serverId: string, places: BoardPlaces | null): Promise<void>
  /** 서버의 이미지. 부를 때마다 읽는다 */
  reviveImages(serverId: string): Promise<ImageList>
  /** [다시 켜기]·[띄우기]의 칸을 연다. at은 지운 컨테이너나 이미지 줄의 번호 */
  reviveForm(serverId: string, at: number, again?: boolean): Promise<RunOpened>
  /** 칸대로 띄운다. 환경변수의 값은 서버의 docker까지 표준 입력으로만 간다 */
  reviveRun(serverId: string, at: number, spec: RunSpec, again?: boolean): Promise<RunResult>
  onLocked(cb: () => void): () => void
  /** 시작·정지·재시작. 끝나고 다시 읽은 뒤에 돌아온다 */
  change(serverId: string, containerId: string, change: ContainerChange): Promise<ChangeResult>
  /** 멈춘 컨테이너를 삭제한다. 볼륨과 이미지는 남는다 */
  remove(serverId: string, containerId: string): Promise<ChangeResult>
}

export interface LeftoverBridge {
  list(): Promise<LeftoverNotice[]>
  /** 끝낸 것을 확인하지 못하면 false */
  end(noticeId: string): Promise<boolean>
  onChanged(cb: (notices: LeftoverNotice[]) => void): Unsubscribe
}

export interface PreloadBridge {
  store: DataBridge
  files: FilesBridge
  transfers: TransferBridge
  quit: QuitBridge
  terminal: TerminalBridge
  leftovers: LeftoverBridge
  screen: ScreenBridge
  monitoring: MonitoringBridge
  containers: ContainersBridge
  /** 화면 글을 고를 때 */
  os: Os
  /** 시험용 암호화로 켰다. 화면에 계속 표시한다 */
  testData: boolean
  /** 창을 열 때의 테마. 화면이 설정을 읽기 전에 쓴다 */
  initialTheme: ThemeName
  /** 창 버튼과 창 바탕을 앱 테마에 맞춘다. remember면 다음에 켤 때의 첫 테마로 기억한다 */
  setTheme(theme: ThemeName, remember: boolean): void
  /** 주소처럼 짧은 글을 클립보드에 넣는다. 비밀값은 보내지 않는다 */
  copyText(text: string): void
  onMenuCommand(cb: (command: MenuCommand) => void): () => void
  /** 저장 안 한 파일의 이름. main이 알고 있어야 끄기 전에 막는다 */
  unsaved(names: string[]): void
  onQuitAsk(cb: (reason: QuitReason) => void): () => void
  answerQuit(answer: QuitAnswer): void
  /** 화면 전체를 한 단계 키우거나(1) 줄인다(-1). 0은 원래 크기 */
  zoom(step: -1 | 0 | 1): void
  /** 편집 메뉴의 복사·붙여넣기와 같은 일 */
  edit(command: 'copy' | 'paste'): void
  /** 창이 전체 화면인지. 지금 값으로 바로 한 번 부르고, 바뀔 때마다 부른다 */
  onFullScreen(cb: (fullScreen: boolean) => void): () => void
}

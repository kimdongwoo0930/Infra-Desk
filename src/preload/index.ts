import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { EVENTS, INVOKE, IPC, type ContainersBridge, type DataBridge, type FilesBridge, type InvokeChannel, type LeftoverBridge, type MonitoringBridge, type ScreenBridge, type PreloadBridge, type TerminalBridge } from '../shared/bridge/bridge'
import { MENU_COMMANDS, type MenuCommand } from '../shared/bridge/menu'
import type { QuitBridge } from '../shared/bridge/quit'
import type { Os } from '../shared/config/os'
import type { TransferBridge } from '../shared/models/transfer'
import { exposeDevBridge } from './dev'
import { fullScreenFeed } from './fullScreen'
import { uploadPaths } from './uploadPaths'

// 채널 이름은 여기서 정한다. 화면이 채널을 골라 부르는 함수는 내놓지 않는다
const call =
  <T extends (...args: never[]) => Promise<unknown>>(channel: InvokeChannel): T =>
  ((...args: unknown[]) => ipcRenderer.invoke(channel, ...args)) as unknown as T

function listen<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, value: T): void => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const store: DataBridge = {
  settings: {
    get: call(INVOKE.settingsGet),
    update: call(INVOKE.settingsUpdate),
    importLegacy: call(INVOKE.settingsImportLegacy),
    onChanged: (cb) => listen(EVENTS.settingsChanged, cb)
  },
  servers: {
    list: call(INVOKE.serversList),
    save: call(INVOKE.serversSave),
    update: call(INVOKE.serversUpdate),
    move: call(INVOKE.serversMove),
    remove: call(INVOKE.serversRemove),
    statuses: call(INVOKE.serversStatuses),
    onStatuses: (cb) => listen(EVENTS.statusesChanged, cb),
    infos: call(INVOKE.serversInfos),
    onInfos: (cb) => listen(EVENTS.infosChanged, cb),
    recheck: call(INVOKE.serversRecheck)
  },
  check: {
    start: call(INVOKE.checkStart),
    startSaved: call(INVOKE.checkStartSaved),
    startEdit: call(INVOKE.checkStartEdit),
    trust: call(INVOKE.checkTrust),
    answer: call(INVOKE.checkAnswer),
    openLogin: call(INVOKE.checkOpenLogin),
    trustChangedKey: call(INVOKE.checkTrustChangedKey),
    cancel: call(INVOKE.checkCancel),
    onChanged: (cb) => listen(EVENTS.checkChanged, cb)
  },
  groups: {
    list: call(INVOKE.groupsList),
    create: call(INVOKE.groupsCreate),
    rename: call(INVOKE.groupsRename),
    remove: call(INVOKE.groupsRemove),
    setCollapsed: call(INVOKE.groupsSetCollapsed)
  },
  keys: {
    list: call(INVOKE.keysList),
    inspect: call(INVOKE.keysInspect),
    add: call(INVOKE.keysAdd),
    cancelAdd: call(INVOKE.keysCancelAdd),
    pickFile: call(INVOKE.keysPickFile),
    rename: call(INVOKE.keysRename),
    remove: call(INVOKE.keysRemove)
  },
  data: {
    usage: call(INVOKE.dataUsage),
    clearSecrets: call(INVOKE.dataClearSecrets),
    clearMonitoring: call(INVOKE.dataClearMonitoring),
    openFolder: call(INVOKE.dataOpenFolder)
  },
  problems: {
    take: call(INVOKE.problemsTake),
    onChanged: (cb) => listen(EVENTS.problemsChanged, () => cb())
  },
  importFrom: {
    sshConfig: call(INVOKE.importSshConfig),
    tailscale: call(INVOKE.importTailscale),
    onTailscaleChanged: (cb) => listen(EVENTS.tailscaleChanged, () => cb()),
    tailscaleOpener: call(INVOKE.tailscaleOpener),
    openTailscale: call(INVOKE.tailscaleOpen)
  },
  onDataChanged: (cb) => listen(EVENTS.dataChanged, () => cb())
}

const monitoring: MonitoringBridge = {
  now: (serverId) => ipcRenderer.sendSync(IPC.overviewNow, serverId),
  watch: call(INVOKE.overviewWatch),
  unwatch: call(INVOKE.overviewUnwatch),
  watchTab: call(INVOKE.monitoringWatch),
  unwatchTab: call(INVOKE.monitoringUnwatch),
  summaries: call(INVOKE.overviewSummaries),
  watchHome: call(INVOKE.homeWatch),
  unwatchHome: call(INVOKE.homeUnwatch),
  onCard: (cb) => listen(EVENTS.cardChanged, cb),
  history: call(INVOKE.monitoringHistory),
  portNames: call(INVOKE.overviewPortNames),
  portUnlock: call(INVOKE.overviewPortUnlock),
  portCancel: call(INVOKE.overviewPortCancel),
  onOverview: (cb) => listen(EVENTS.overviewChanged, cb),
  onSummary: (cb) => listen(EVENTS.summaryChanged, cb)
}

const containers: ContainersBridge = {
  watch: call(INVOKE.containersWatch),
  unwatch: call(INVOKE.containersUnwatch),
  refresh: call(INVOKE.containersRefresh),
  unlock: call(INVOKE.containersUnlock),
  cancel: call(INVOKE.containersCancel),
  onChanged: (cb) => listen(EVENTS.containersChanged, cb),
  onEnvCleared: (cb) => listen(EVENTS.containersEnvCleared, cb),
  openLog: call(INVOKE.containersLogOpen),
  ackLog: call(INVOKE.containersLogAck),
  closeLog: call(INVOKE.containersLogClose),
  onLog: (cb) => listen(EVENTS.containersLog, cb),
  saveLog: call(INVOKE.containersLogSave),
  openEnv: call(INVOKE.containersEnvOpen),
  revealEnv: call(INVOKE.containersEnvReveal),
  closeEnv: call(INVOKE.containersEnvClose),
  askSecrets: call(INVOKE.containersSecretsAsk),
  unlockSecrets: call(INVOKE.containersSecretsUnlock),
  cancelSecrets: call(INVOKE.containersSecretsCancel),
  change: call(INVOKE.containersChange),
  remove: call(INVOKE.containersRemove),
  composeCheck: call(INVOKE.containersComposeCheck),
  composeStart: call(INVOKE.containersComposeStart),
  composeCheckFile: call(INVOKE.containersComposeCheckFile),
  composeCheckPath: call(INVOKE.containersComposeCheckPath),
  composeRun: call(INVOKE.containersComposeRun),
  composeResume: call(INVOKE.containersComposeResume),
  pullStart: call(INVOKE.containersPullStart),
  pullList: call(INVOKE.containersPullList),
  pullResume: call(INVOKE.containersPullResume),
  onPull: (cb) => listen(EVENTS.containersPull, cb),
  composeDismiss: call(INVOKE.containersComposeDismiss),
  reviveList: call(INVOKE.containersReviveList),
  reviveFind: call(INVOKE.containersReviveFind),
  reviveForget: call(INVOKE.containersReviveForget),
  boardPlaces: call(INVOKE.containersBoardLoad),
  saveBoardPlaces: call(INVOKE.containersBoardSave),
  reviveImages: call(INVOKE.containersReviveImages),
  reviveForm: call(INVOKE.containersReviveForm),
  reviveRun: call(INVOKE.containersReviveRun),
  onLocked: (cb) => listen(EVENTS.containersLocked, cb),
  onCompose: (cb) => listen(EVENTS.containersCompose, cb)
}

// 첫 그림 전에 필요해서 동기로 묻는다
const initial = ipcRenderer.sendSync(IPC.initialTheme) as { theme: unknown; os: Os; testData: boolean; fullScreen: boolean } | null

const fullScreen = fullScreenFeed(initial?.fullScreen)
ipcRenderer.on(IPC.fullScreen, (_event, value: unknown) => fullScreen.set(value))

const files: FilesBridge = {
  home: call(INVOKE.filesHome),
  list: call(INVOKE.filesList),
  read: call(INVOKE.filesRead),
  save: call(INVOKE.filesSave),
  check: call(INVOKE.filesCheck),
  settle: call(INVOKE.filesSettle),
  progress: call(INVOKE.filesProgress),
  drop: call(INVOKE.filesDrop),
  sudoAsks: call(INVOKE.filesSudoAsks),
  unlock: call(INVOKE.filesUnlock),
  unlockCancel: call(INVOKE.filesUnlockCancel),
  create: call(INVOKE.filesCreate),
  rename: call(INVOKE.filesRename),
  removeLook: call(INVOKE.filesRemoveLook),
  removeCount: call(INVOKE.filesRemoveCount),
  removeDrop: call(INVOKE.filesRemoveDrop),
  remove: call(INVOKE.filesRemove),
  pasteLook: call(INVOKE.filesPasteLook),
  paste: call(INVOKE.filesPaste),
  pasteCancel: call(INVOKE.filesPasteCancel)
}

const transfers: TransferBridge = {
  look: call(INVOKE.transfersLook),
  lookUpload: (serverId, folder, files) => ipcRenderer.invoke(INVOKE.transfersLookUpload, serverId, folder, uploadPaths(files, (file) => webUtils.getPathForFile(file))),
  pickUpload: call(INVOKE.transfersPickUpload),
  lookCancel: call(INVOKE.transfersLookCancel),
  start: call(INVOKE.transfersStart),
  checkName: call(INVOKE.transfersCheckName),
  list: call(INVOKE.transfersList),
  takeRestored: call(INVOKE.transfersTakeRestored),
  remove: call(INVOKE.transfersRemove),
  cancel: call(INVOKE.transfersCancel),
  cancelAll: call(INVOKE.transfersCancelAll),
  resume: call(INVOKE.transfersResume),
  lookAsAdmin: call(INVOKE.transfersLookAsAdmin),
  resumeAll: call(INVOKE.transfersResumeAll),
  clearDone: call(INVOKE.transfersClearDone),
  reveal: call(INVOKE.transfersReveal),
  pickFolder: call(INVOKE.transfersPickFolder),
  onPicked: (cb) => listen(EVENTS.transfersPicked, cb),
  onChanged: (cb) => listen(EVENTS.transfersChanged, cb)
}

const quit: QuitBridge = {
  state: call(INVOKE.quitState),
  stop: call(INVOKE.quitStop),
  onChanged: (cb) => listen(EVENTS.quitChanged, cb)
}

const terminal: TerminalBridge = {
  create: call(INVOKE.terminalCreate),
  start: call(INVOKE.terminalStart),
  write: call(INVOKE.terminalWrite),
  resize: call(INVOKE.terminalResize),
  ack: call(INVOKE.terminalAck),
  clear: call(INVOKE.terminalClear),
  install: call(INVOKE.terminalInstall),
  close: call(INVOKE.terminalClose),
  forget: call(INVOKE.terminalForget),
  onEvent: (cb) => listen(EVENTS.terminal, cb)
}

const leftovers: LeftoverBridge = {
  list: call(INVOKE.leftoversList),
  end: call(INVOKE.leftoversEnd),
  onChanged: (cb) => listen(EVENTS.leftoversChanged, cb)
}

const screen: ScreenBridge = {
  restore: call(INVOKE.screenRestore),
  save: call(INVOKE.screenSave),
  opening: call(INVOKE.screenOpening),
  claimMarkNotice: call(INVOKE.screenMarkNotice)
}

// renderer에 허용할 것만 여기에 더한다
const bridge: PreloadBridge = {
  store,
  terminal,
  files,
  transfers,
  quit,
  leftovers,
  screen,
  monitoring,
  containers,
  os: initial?.os ?? 'mac',
  testData: initial?.testData === true,
  initialTheme: initial?.theme === 'light' ? 'light' : 'dark',
  setTheme: (theme, remember) => ipcRenderer.send(IPC.setTheme, theme, remember),
  copyText: (text) => ipcRenderer.send(IPC.copyText, text),
  onMenuCommand: (cb) => {
    const listener = (_event: IpcRendererEvent, command: MenuCommand): void => {
      if (MENU_COMMANDS.includes(command)) cb(command)
    }
    ipcRenderer.on(IPC.menuCommand, listener)
    return () => ipcRenderer.removeListener(IPC.menuCommand, listener)
  },
  onFullScreen: fullScreen.on,
  unsaved: (names) => ipcRenderer.send(IPC.unsaved, names),
  onQuitAsk: (cb) => {
    const listener = (_event: IpcRendererEvent, reason: unknown): void => {
      if (reason === 'quit' || reason === 'close' || reason === 'logout') cb(reason)
    }
    ipcRenderer.on(IPC.quitAsk, listener)
    return () => ipcRenderer.removeListener(IPC.quitAsk, listener)
  },
  answerQuit: (answer) => ipcRenderer.send(IPC.quitAnswer, answer),
  zoom: (step) => ipcRenderer.send(IPC.zoom, step),
  edit: (command) => ipcRenderer.send(IPC.edit, command)
}

contextBridge.exposeInMainWorld('api', bridge)

if (import.meta.env.DEV) exposeDevBridge()

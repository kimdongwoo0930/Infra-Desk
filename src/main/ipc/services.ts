// 저장소와 연결 확인 서비스를 만들고 화면에 연다
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, shell, webContents, type IpcMainInvokeEvent } from 'electron'
import { EVENTS, type InvokeChannel } from '../../shared/bridge/bridge'
import type { Problem } from '../../shared/models/app'
import { createOffered } from '../importFrom/offered'
import { readSshConfig } from '../importFrom/sshConfig/read'
import { createCheckService } from '../ssh/check/service'
import { createPool } from '../ssh/pool/pool'
import { userConnect } from '../ssh/pool/userConnect'
import { createServerFiles } from '../ssh/files/files'
import { fileChannels } from './fileHandlers'
import { createTransfers } from '../ssh/transfer/transfers'
import { createAdmin } from '../ssh/admin/admin'
import { transferChannels } from './transferHandlers'
import { createLeftovers } from '../ssh/terminal/leftovers'
import { createTerminals } from '../ssh/terminal/terminals'
import { terminalChannels } from './terminalHandlers'
import { createScreenHandlers, screenChannels } from './screenHandlers'
import { createTailscaleOpener } from '../importFrom/tailscale/open'
import { createTailscaleReader } from '../importFrom/tailscale/read'
import { watchTailscale } from '../importFrom/tailscale/watch'
import { tailscaleWatchMs } from '../config/importFrom'
import { createSignLine } from '../ssh/connection/signLine'
import { failuresOnly } from '../log/failuresOnly'
import { createChecks, type Checks } from '../monitoring/checks/checks'
import { createHistory } from '../monitoring/history/store'
import { createMonitor, type Monitor } from '../monitoring/monitor'
import { createReader } from '../monitoring/reader'
import { createMonitorViews, monitorChannels, portChannels } from './monitorHandlers'
import { createPortsWatch, type PortsWatch } from '../monitoring/ports/watch'
import { createAsks } from './asks'
import { createContainerViews, containerChannels } from './containerHandlers'
import { createContainersWatch, type ContainersWatch } from '../containers/watch'
import { createContainerReader } from '../containers/reader'
import { createContainerShells, type ContainerShells } from '../containers/shells'
import { createEnvViews, type EnvViews } from '../containers/envViews'
import { createPulls, type Pulls } from '../containers/pulls'
import { createRedeploys, type Redeploys } from '../containers/redeploys'
import { containerBoardPlacesMax, containerKnownStacksMax, containerRemovedMax } from '../config/containers'
import { errorCode } from '../store/jsonDoc'
import { createRemovedContainers, type RemovedContainers } from '../store/removedContainers'
import { createKnownStacks, type KnownStacks } from '../store/knownStacks'
import { createBoardPlaces, type BoardPlacesStore } from '../store/boardPlaces'
import { createRevive, type Revive } from '../containers/revive'
import { isMacOs } from '../commands/server/mac/facts'
import { createRemember } from '../containers/remember'
import { createLogStreams, type LogStreams } from '../containers/logStreams'
import { saveLog } from '../containers/saveLog'
import { dockerPlaces, findPlaces } from '../commands/containers/places'
import { createProgramsWatch, type ProgramsWatch } from '../monitoring/programs/watch'
import { isId } from './validate'
import { createCommandLog } from '../log/commandLog'
import { REAL_FEATURES } from '../../shared/config/features'
import { homeDir, MOCK, sudoProgram, useTestCipher } from '../system/env'
import { createHandlers } from './handlers'
import { expandPath, tildify } from '../system/paths'
import { platform } from '../system/platform'
import { isOnline, networkKey, tailscaleUp } from '../system/network'
import { safeStorageCipher } from '../store/safeStorageCipher'
import { sendTo, sendToWindows } from './send'
import { defaultAgentSocket } from '../ssh/connection/agent'
import { createData, type DataService } from '../store/dataService'
import { testCipher } from '../store/testCipher'

export function createServices(onSettings: () => void) {
  /** 화면이 아직 안 가져간 것 */
  let problems: Problem[] = []
  if (useTestCipher()) console.warn('시험용 암호화를 써요. 키체인은 쓰지 않아요')

  const report = (problem: Problem): void => {
    problems.push(problem)
    sendToWindows(EVENTS.problemsChanged)
  }
  const data: DataService = createData({
    dir: app.getPath('userData'),
    home: homeDir(),
    cipher: useTestCipher() ? testCipher : safeStorageCipher,
    report,
    // 새 연결이 기록을 읽기 전에 표시를 줄에 세운다. 읽기는 앞의 쓰기를 기다린다
    moved: (serverId) => {
      if (!monitoring) return
      monitor?.moved(serverId)
      checkList?.reset(serverId)
      void history.append(serverId, { at: Date.now(), intervalMin: 1, values: {}, moved: true })
    }
  })

  // 화면의 스위치와 상관없이 켠다
  const commandLog = createCommandLog({
    dir: join(app.getPath('userData'), 'logs'),
    keepDays: () => data.settings.get().data.keepLogDays,
    report
  })
  commandLog.start()

  const stepOptions = {
    log: commandLog,
    os: platform().os,
    home: homeDir,
    tailscaleOn: tailscaleUp,
    agentSocket: () => defaultAgentSocket(platform().os, process.env)
  }
  // 모니터링이 꺼져 있으면 서버에 아무것도 보내지 않고 파일도 만들지 않는다
  const monitoring = REAL_FEATURES.metrics && !MOCK
  let monitor: Monitor | undefined
  let ports: PortsWatch | undefined
  let programs: ProgramsWatch | undefined
  let checkList: Checks | undefined
  let containers: ContainersWatch | undefined
  let redeploys: Redeploys | undefined
  let pulls: Pulls | undefined
  let shells: ContainerShells | undefined
  const history = createHistory({ dir: join(app.getPath('userData'), 'monitoring'), keepDays: () => data.settings.get().monitoring.keepDays, report })

  /** 끊긴 재배포·이미지 받기에 다시 붙는다(아래에서 만든다) */
  const reattach = (): void => {
    redeploys?.sync()
    pulls?.sync()
  }
  // 사용자의 확인과 자동 연결이 agent의 차례를 같이 선다
  const signLine = createSignLine()
  const pool = createPool({
    signLine,
    data,
    stepOptions,
    isOnline,
    networkKey,
    // 상태 읽기가 꺼져 있으면 자동 연결도 통과한 연결을 쥐는 것도 하지 않는다. 예시 데이터는 main의 서버를 쓰지 않는다
    enabled: REAL_FEATURES.serverStatus && !MOCK,
    statusesChanged: (all) => {
      sendToWindows(EVENTS.statusesChanged, all)
      monitor?.sync()
      ports?.sync()
      programs?.sync()
      containers?.sync()
      reattach()
      checkList?.sync()
    },
    infosChanged: (all) => {
      sendToWindows(EVENTS.infosChanged, all)
      ports?.sync()
      programs?.sync()
      containers?.sync()
      reattach()
    },
    dataChanged: () => sendToWindows(EVENTS.dataChanged),
    resumed: () => {
      terminals.probe()
      files.probe()
      transfers.probe()
    },
    listChanged: () => {
      files.serversChanged()
      transfers.serversChanged()
      terminals.serversChanged()
      leftovers.serversChanged()
      monitor?.sync()
      ports?.sync()
      programs?.sync()
      containers?.sync()
      reattach()
      checkList?.sync()
    },
    attempted: (serverId) => monitorViews.changed(serverId),
    dropped: (serverId) => checkList?.dropped(serverId),
    loginChanged: (serverId) => checkList?.reset(serverId),
    connected: (serverId, connection) => {
      void leftovers.connected(serverId, connection).catch(() => {})
      files.connected(serverId)
      transfers.connected(serverId)
      monitor?.sync()
      ports?.sync()
      programs?.sync()
      containers?.sync()
      reattach()
      checkList?.sync()
    }
  })

  const serverIds = (): string[] => data.servers.list().map((server) => server.id)
  const monitorViews = createMonitorViews({
    monitor: () => monitor,
    ports: () => ports,
    programs: () => programs,
    checks: () => checkList,
    servers: serverIds,
    watchingSec: () => data.settings.get().monitoring.watchingSec,
    windows: () => BrowserWindow.getAllWindows().map((window) => window.webContents.id),
    visible: (owner) => {
      const contents = webContents.fromId(owner)
      const window = contents && BrowserWindow.fromWebContents(contents)
      return Boolean(window && window.isVisible() && !window.isMinimized())
    },
    send: (owner, channel, payload) => sendTo(webContents.fromId(owner), channel, payload)
  })
  if (monitoring) {
    const log = failuresOnly(commandLog)
    const found = createChecks({
      servers: serverIds,
      connection: (id) => pool.connection(id),
      lines: () => {
        const { cpuCheckPercent: cpu, memoryCheckPercent: memory, diskCheckPercent: disk } = data.settings.get().monitoring
        return { cpu, memory, disk }
      },
      history,
      changed: monitorViews.changed
    })
    checkList = found
    monitor = createMonitor({
    growth: (serverId) => checkList?.growth(serverId),
      observed: found,
      servers: serverIds,
      connection: (id) => pool.connection(id),
      status: (id) => pool.statuses()[id],
      info: (id) => pool.infos()[id],
      reader: (id, connection, mac) => createReader({ target: { connection, server: { id, name: data.servers.get(id)?.name ?? '' }, log }, mac }),
      settings: () => data.settings.get().monitoring,
      history,
      attempts: pool.attempts,
      changed: monitorViews.changed
    })
    history.start()
  }

  // tmux는 기능과 설정이 모두 켜져 있을 때
  const useTmux = (): boolean => REAL_FEATURES.tmux && data.settings.get().terminal.useTmux

  const terminals = createTerminals({
    data,
    stepOptions,
    signLine,
    hostKeyPassed: pool.hostKeyPassed,
    looked: pool.lookAgain,
    tmux: useTmux,
    connection: (serverId) => pool.connection(serverId),
    // 컨테이너 셸은 아래에서 만든 뒤에 쓴다
    boxes: {
      name: (serverId, containerId) => shells?.name(serverId, containerId),
      open: async (...args) => shells?.open(...args) ?? { problem: 'failed' }
    },
    send: (owner, event) => sendTo(webContents.fromId(owner), EVENTS.terminal, event),
    // 가려지거나 접은 창은 타이머가 1초~1분으로 늦어진다. 그러면 화면이 못 그려 서버의 명령이 멈춘다
    held: (owner, has) => webContents.fromId(owner)?.setBackgroundThrottling(!has)
  })

  // 파일, 전송, 열린 포트의 이름 보기가 같이 쓴다. 비밀번호의 기억과 지우는 때가 하나다
  const admin = createAdmin({ sudo: sudoProgram(), log: commandLog })
  shells = createContainerShells({ watch: () => containers, admin })

  if (monitoring) {
    ports = createPortsWatch({
      servers: serverIds,
      server: (id) => data.servers.get(id) ?? undefined,
      connection: (id) => pool.connection(id),
      info: (id) => pool.infos()[id],
      admin,
      log: failuresOnly(commandLog),
      changed: monitorViews.changed
    })
    programs = createProgramsWatch({
      server: (id) => data.servers.get(id) ?? undefined,
      connection: (id) => pool.connection(id),
      info: (id) => pool.infos()[id],
      log: failuresOnly(commandLog),
      changed: monitorViews.changed,
      everySec: () => data.settings.get().monitoring.watchingSec
    })
  }

  const containerViews = createContainerViews({
    containers: () => containers,
    servers: serverIds,
    visible: (owner) => {
      const contents = webContents.fromId(owner)
      const window = contents && BrowserWindow.fromWebContents(contents)
      return Boolean(window && window.isVisible() && !window.isMinimized())
    },
    send: (owner, channel, payload) => sendTo(webContents.fromId(owner), channel, payload),
    logs: () => logStreams,
    env: () => envViews,
    redeploys: () => redeploys,
    pulls: () => pulls,
    revive: () => revive,
    places: () => boardPlaces,
    save: async (container, text) => {
      const folder = expandPath(data.settings.get().files.downloadDir, homeDir())
      if (!folder) throw new Error('다운로드 폴더가 없어요')
      return basename(await saveLog(folder, container, text, platform().os))
    }
  })
  let logStreams: LogStreams | undefined
  let envViews: EnvViews | undefined
  let removedContainers: RemovedContainers | undefined
  let knownStacks: KnownStacks | undefined
  let boardPlaces: BoardPlacesStore | undefined
  let revive: Revive | undefined
  if (REAL_FEATURES.containers && !MOCK) {
    const log = failuresOnly(commandLog)
    removedContainers = createRemovedContainers({ path: join(app.getPath('userData'), 'removed-containers.json'), max: containerRemovedMax, report })
    knownStacks = createKnownStacks({ path: join(app.getPath('userData'), 'known-stacks.json'), max: containerKnownStacksMax, report })
    const remember = createRemember(knownStacks)
    boardPlaces = createBoardPlaces({ path: join(app.getPath('userData'), 'board-places.json'), max: containerBoardPlacesMax, report })
    containers = createContainersWatch({
      servers: serverIds,
      server: (id) => data.servers.get(id) ?? undefined,
      connection: (id) => pool.connection(id),
      info: (id) => pool.infos()[id],
      admin,
      reader: (server, connection, mac, rest) => createContainerReader({ server, connection, places: dockerPlaces(mac), admin, log, record: commandLog, rest }),
      refreshSec: () => data.settings.get().containers.refreshSec,
      normalMin: () => data.settings.get().monitoring.normalMin,
      changed: containerViews.changed,
      // 끊겼거나 잠갔으면 그 서버의 환경변수 값을 지운다
      dropped: (id) => envViews?.clear(id),
      // 못 적어도 삭제는 된 것이다
      removed: (id, container, read) => void removedContainers?.add(id, container, read).catch((error: unknown) => console.error('삭제한 컨테이너를 적지 못했어요', errorCode(error))),
      listed: (id, list, reader, server) => void remember?.(id, list, reader, server).catch((error: unknown) => console.error('compose 스택을 적지 못했어요', errorCode(error)))
    })
    const watch = containers
    redeploys = createRedeploys({ watch: () => containers, changed: containerViews.composeChanged })
    pulls = createPulls({ watch: () => containers, changed: containerViews.pullChanged })
    revive = createRevive({ watch: () => containers, known: knownStacks, removed: removedContainers, places: (id) => findPlaces(isMacOs(pool.infos()[id]?.os ?? '')), ran: (id, file) => redeploys?.projectOf(id, file) })
    logStreams = createLogStreams({
      open: watch.logs,
      lines: () => data.settings.get().containers.logLines,
      send: (owner, batch) => sendTo(webContents.fromId(owner), EVENTS.containersLog, batch),
      failed: (serverId, exit) => {
        const server = data.servers.get(serverId)
        // 로그의 글과 docker의 말은 적지 않는다
        if (server) commandLog.record({ server: { id: server.id, name: server.name }, requester: 'user', risk: 'read', label: '컨테이너 로그 읽기', command: `docker: 종료 코드 ${exit}`, result: 'refused', ms: 0 })
      }
    })
    envViews = createEnvViews({
      read: watch.env,
      mask: () => data.settings.get().containers.maskEnv,
      proof: watch.proof,
      cleared: (owner, what) => sendTo(webContents.fromId(owner), EVENTS.containersEnvCleared, what),
      note: (serverId, name, passed) => {
        const server = data.servers.get(serverId)
        // 변수의 이름과 값은 적지 않는다
        if (server) commandLog.record({ server: { id: server.id, name: server.name }, requester: 'user', risk: 'read', label: `컨테이너의 비밀값 보기: ${name}`, command: '', result: passed ? 'ok' : 'refused', ms: 0 })
      }
    })
  }

  const files = createServerFiles({
    data,
    log: commandLog,
    admin,
    // 편집기의 저장과 업로드의 덮어쓰기가 같은 파일을 같이 쓰지 않게 서로 묻는다
    uploading: (server, asker, target) => transfers.uploading(server, asker, target),
    connect: (server, signal) => userConnect({ data, stepOptions, signLine, hostKeyPassed: pool.hostKeyPassed, looked: pool.lookAgain }, server, signal)
  })

  // 전송은 파일과 다른 연결을 쓴다. 큰 파일이 오가도 트리와 편집기가 기다리지 않는다
  const transfers = createTransfers({
    data,
    admin,
    log: commandLog,
    editing: files,
    home: homeDir,
    // 못 끝낸 전송을 적어 두었다가 다음에 켰을 때 "멈춤"으로 보인다
    dataDir: app.getPath('userData'),
    connect: (server, signal) => userConnect({ data, stepOptions, signLine, hostKeyPassed: pool.hostKeyPassed, looked: pool.lookAgain }, server, signal),
    // 끊긴 전송을 스스로 다시 하는 것은 조회 연결이 살아 있을 때만
    quietConnect: (server, signal) => pool.quietConnect(server, signal),
    online: (serverId) => pool.connection(serverId) !== undefined,
    holdAwake: () => {
      const id = powerSaveBlocker.start('prevent-app-suspension')
      return () => powerSaveBlocker.stop(id)
    },
    reveal: (path) => shell.showItemInFolder(path),
    changed: (all) => sendToWindows(EVENTS.transfersChanged, all)
  })

  const pickDownloadFolder = async (): Promise<string | null> => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const current = expandPath(data.settings.get().files.downloadDir, homeDir())
    const options: Electron.OpenDialogOptions = { title: '다운로드 폴더 고르기', ...(current && { defaultPath: current }), properties: ['openDirectory', 'createDirectory'] }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const folder = tildify(result.filePaths[0], homeDir())
    const next = await data.settings.update({ files: { downloadDir: folder } })
    if (next.files.downloadDir !== folder) return null
    onSettings()
    sendToWindows(EVENTS.settingsChanged, next)
    return folder
  }

  // 맥은 파일과 폴더를 한 창에서 고른다. Windows와 리눅스는 한 창에서 둘 다 안 된다
  const pickUploadFiles = async (what: 'file' | 'folder'): Promise<string[] | null> => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const kinds: ('openFile' | 'openDirectory')[] = platform().os === 'mac' ? ['openFile', 'openDirectory'] : [what === 'folder' ? 'openDirectory' : 'openFile']
    const options: Electron.OpenDialogOptions = { title: '업로드할 것 고르기', properties: [...kinds, 'multiSelections', 'showHiddenFiles'] }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths
  }

  const leftovers = createLeftovers({
    data,
    log: commandLog,
    terminals,
    connection: (serverId) => pool.connection(serverId),
    tmux: useTmux,
    changed: (notices) => sendToWindows(EVENTS.leftoversChanged, notices)
  })

  // 자동 연결(과 남은 세션 정리)을 시작하기 전에 만든다
  const screen = createScreenHandlers(data)

  // ssh config를 읽어 화면에 보여줄 때 여기에 적고, 확인과 저장이 여기를 본다
  const offered = createOffered()
  const checks = createCheckService({
    signLine,
    offered,
    data,
    pool,
    ...stepOptions,
    openExternal: (url) => shell.openExternal(url),
    send: (owner, check) => sendTo(webContents.fromId(owner), EVENTS.checkChanged, check),
    dataChanged: () => sendToWindows(EVENTS.dataChanged),
    report
  })

  const readTailscale = createTailscaleReader()
  watchTailscale(tailscaleUp, () => sendToWindows(EVENTS.tailscaleChanged), tailscaleWatchMs)

  const handlers = createHandlers({
    data,
    checks,
    pool,
    log: commandLog,
    offered,
    readSshConfig: () => readSshConfig({ home: homeDir() }),
    readTailscale: () => readTailscale(),
    tailscale: createTailscaleOpener({ openPath: (path) => shell.openPath(path) }),
    async pickKeyFile() {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const options: Electron.OpenDialogOptions = {
        title: '키 파일 고르기',
        defaultPath: join(homeDir(), '.ssh'),
        properties: ['openFile', 'showHiddenFiles']
      }
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
      // 화면에는 저장하는 모양(~/…)으로
      return result.canceled || !result.filePaths[0] ? null : tildify(result.filePaths[0], homeDir())
    },
    takeProblems: () => problems.splice(0),
    openDataFolder: () => shell.openPath(app.getPath('userData')),
    dataChanged: () => sendToWindows(EVENTS.dataChanged),
    beforeServerRemoved: async (id) => {
      const [mayRemain] = await Promise.all([terminals.endSaved(id), transfers.removing(id)])
      return mayRemain
    },
    monitoring: {
      usage: () => history.usage(),
      clear: async () => {
        await history.clear()
        monitor?.cleared()
        checkList?.cleared()
      },
      removed: async (id) => {
        monitor?.sync()
        ports?.sync()
        programs?.sync()
        containers?.sync()
        reattach()
        checkList?.sync()
        await removedContainers?.forget(id).catch((error: unknown) => console.error('삭제한 컨테이너의 기록을 지우지 못했어요', errorCode(error)))
        await knownStacks?.forget(id).catch((error: unknown) => console.error('기억한 compose 스택을 지우지 못했어요', errorCode(error)))
        await boardPlaces?.forget(id).catch((error: unknown) => console.error('판의 자리를 지우지 못했어요', errorCode(error)))
        await history.removeServer(id)
      }
    },
    settingsChanged: () => {
      monitor?.sync()
      containers?.sync()
      reattach()
      checkList?.settingsChanged()
      // 보관 기간을 줄였으면 바로 지운다
      if (monitoring) void history.cleanup()
      onSettings()
      sendToWindows(EVENTS.settingsChanged, data.settings.get())
    }
  })

  const portAsks = createAsks((id) => ports?.cancel(id))

  /** more: 창과 켜고 끄는 일처럼 index.ts가 갖고 있는 채널 */
  function listen(fromOurWindow: (event: IpcMainInvokeEvent) => boolean, more: Partial<Record<InvokeChannel, (...args: unknown[]) => unknown>>): void {
    const all = (owner: number): Partial<Record<InvokeChannel, (...args: unknown[]) => unknown>> => ({ ...more, ...handlers(owner), ...terminalChannels(terminals, owner, leftovers), ...fileChannels(files, data), ...transferChannels(transfers, data, pickDownloadFolder, pickUploadFiles, (serverId) => sendTo(webContents.fromId(owner), EVENTS.transfersPicked, serverId)), ...screenChannels(screen), ...monitorChannels(monitorViews, owner), ...containerChannels(containerViews, owner), ...portChannels(() => ports, (id): id is string => isId(id) && serverIds().includes(id), owner, portAsks) })
    for (const channel of Object.keys(all(0)) as InvokeChannel[]) {
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        if (!fromOurWindow(event)) throw new Error('허용하지 않는 요청이에요')
        return all(event.sender.id)[channel]?.(...args)
      })
    }
  }

    /** 잠자기, 끄기 */
  const monitorPower = {
    sleep: (): void => {
      envViews?.clear()
      containerViews.locked()
      monitor?.sleep()
      checkList?.sleep()
      ports?.sleep()
      programs?.sleep()
      containers?.sleep()
    },
    lockScreen: (): void => {
      envViews?.clear()
      containerViews.locked()
      containers?.lockScreen()
    },
    unlockScreen: (): void => {
      containers?.unlockScreen()
      reattach()
    },
    wake: (): void => {
      monitor?.wake()
      ports?.wake()
      programs?.wake()
      containers?.wake()
    },
    stop: (): void => {
      ports?.stop()
      programs?.stop()
      containers?.stop()
      checkList?.stop()
      monitor?.stop()
      history.stop()
    }
  }

  return { data, checks, pool, terminals, files, transfers, commandLog, history, monitorViews, containerViews, portAsks, monitorPower, listen }
}

import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  session,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { EVENTS, IPC, type ThemeName } from '../shared/bridge/bridge'
import { installAppMenu } from './app/appMenu'
import { closeDebugging } from './app/debugGuard'
import { APP_INDEX, isAppUrl } from './app/appPath'
import { registerAppScheme, serveApp } from './app/appProtocol'
import { createPasteGate } from './app/pasteGate'
import { watchRenderer } from './app/rendererGuard'
import { quitChannels } from './quit/channels'
import { askSilent, blocksAppQuit, busyFor, createWindowless, type ShowQuestion } from './quit/ask'
import { createDrain, type Work } from './quit/drain'
import { flushBeforeQuit, quitSoon } from './quit/flush'
import { createUnsavedGuard, type GuardedWindow } from './quit/guard'
import { titleBarOverlay, watchFullScreen, windowChrome } from './app/windowChrome'
import { sendTo, sendToWindows } from './ipc/send'
import { createServices } from './ipc/services'
import { watchParent } from './dev/devParent'
import { MOCK, realDataDirs, userDataDir, useTestCipher } from './system/env'
import { platform, shownOs } from './system/platform'
import { watchLock, watchPower, watchScreenLock } from './system/power'
import { probeDir, sameFolder } from './app/dataFolderCheck'
import { APP_ID } from '../shared/config/appId'
import { copyMaxChars } from '../shared/config/limits'
import { adminForgetOnLock } from './config/serverFiles'
import { quitDrainPollMs, quitSilentMs, unsavedNamesMax, windowHeightPx, windowMinHeightPx, windowMinWidthPx, windowWidthPx } from './config/app'

// 맨 먼저 해야 한다. 앱이 준비된 뒤에 지우면 통로가 이미 열려 있다
if (__DEBUG_BUILD__ === 'none') closeDebugging(app.commandLine, process.argv, platform().os === 'windows')
// 이 글이 배포 파일에 있으면 scripts/dist/verify.mjs가 막는다
if (__DEBUG_BUILD__ === 'smoke') console.warn('infradesk-smoke-build: 디버깅 통로를 열 수 있는 켜 보기용 빌드예요')

/** 켤 수 없는 이유를 창으로 알리고 끝낸다 */
function refuseToStart(why: string): never {
  dialog.showErrorBox('InfraDesk를 켤 수 없어요', why)
  app.exit(1)
  process.exit(1)
}

const dataDir = userDataDir()
// 시험용 암호화로 평소 데이터를 건드리지 않게
if (useTestCipher() && realDataDirs().some((real) => sameFolder(dataDir, real))) {
  refuseToStart(`시험용으로 켤 때는 평소 쓰는 데이터 폴더를 쓸 수 없어요.\n다른 폴더를 정해주세요: ${dataDir}`)
}
// 잠금보다 먼저. 폴더에 못 쓰는 것과 이미 켜져 있는 것은 다르다
const unwritable = probeDir(dataDir)
if (unwritable) refuseToStart(`${unwritable}\n\n데이터 폴더: ${dataDir}`)

// Windows는 이 이름표로 작업 표시줄과 알림을 묶는다. 바로 가기의 것과 같아야 한다
if (platform().os === 'windows') app.setAppUserModelId(APP_ID)

// 예전 Swing 앱의 "InfraDesk" 폴더와 겹치지 않게, 앱이 준비되기 전에 정한다
app.setPath('userData', dataDir)
registerAppScheme()

// 같은 데이터 폴더를 둘이 쓰면 서로 덮어쓴다. 또 켜면 켜 둔 창을 앞으로 가져오고 끝낸다
if (!app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => {
  const [window] = BrowserWindow.getAllWindows()
  if (!window) {
    if (app.isReady()) createWindow()
    return
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
})

// 창을 만들기 전에 읽는다
const services = createServices(() => applyTheme(savedTheme()), (owner) => justPressed(owner))
const savedTheme = (): ThemeName => services.data.settings.get().general.theme ?? 'dark'

const RENDERER_DIR = join(__dirname, '../renderer')

/** 개발 서버로 열 때만 있다. 패키징한 앱은 보지 않는다 */
const DEV_URL = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']

// 개발 서버가 사라지면 끈다. 쓰던 파일은 아래 will-quit에서 끝까지 쓴다
if (DEV_URL) {
  watchParent(() => {
    console.warn('개발 서버가 꺼져서 앱도 꺼요')
    app.quit()
  })
}

// 화면이 그려지기 전에 보이는 색. tokens.json의 bg와 같은 값
const WINDOW_BACKGROUND: Record<ThemeName, string> = { dark: '#141415', light: '#F4F4F2' }

// 우리 창의 최상위 화면이 보낸 것만 받는다
const fromOurWindow = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
  BrowserWindow.fromWebContents(event.sender) !== null &&
  event.senderFrame !== null &&
  event.senderFrame === event.sender.mainFrame &&
  isAppUrl(event.senderFrame.url, DEV_URL)

// 화면은 클립보드 권한이 없어서 main이 대신 넣는다
function handleCopyText(): void {
  ipcMain.on(IPC.copyText, (event, text: unknown) => {
    if (!fromOurWindow(event) || typeof text !== 'string' || text.length > copyMaxChars) return
    clipboard.writeText(text)
  })
}

// Chromium의 확대 메뉴와 같은 단계(0.5)
function handleZoom(): void {
  ipcMain.on(IPC.zoom, (event, step: unknown) => {
    if (!fromOurWindow(event) || (step !== -1 && step !== 0 && step !== 1)) return
    event.sender.setZoomLevel(step === 0 ? 0 : event.sender.getZoomLevel() + step * 0.5)
  })
}

const pasteGates = new WeakMap<WebContents, ReturnType<typeof createPasteGate>>()
// 붙여넣기와 같은 문지기를 따로 둔다. 여기서 본 것이 붙여넣기의 한 번을 쓰지 않게
const pressGates = new WeakMap<WebContents, ReturnType<typeof createPasteGate>>()

/** 그 창에 포커스가 있고 사용자가 방금 눌렀다 */
function justPressed(owner: number): boolean {
  const contents = webContents.fromId(owner)
  if (!contents) return false
  const focused = BrowserWindow.fromWebContents(contents)?.isFocused() === true
  return pressGates.get(contents)?.take(focused) === true
}

function handleEdit(): void {
  ipcMain.on(IPC.edit, (event, command: unknown) => {
    if (!fromOurWindow(event) || (command !== 'copy' && command !== 'paste')) return
    const focused = BrowserWindow.fromWebContents(event.sender)?.isFocused() === true
    if (command === 'paste' && pasteGates.get(event.sender)?.take(focused) !== true) return
    event.sender[command]()
  })
}

/** 끄기 전에 볼 하던 일 */
const work = (): Work => ({
  lines: services.transfers.list(),
  copies: services.files.work.copies(),
  removes: services.files.work.removes(),
  choosing: services.transfers.choosing(),
  failed: services.files.work.failed()
})

/** 묻거나 기다린 뒤에 다시 끄는 길 */
const quitAgain = (): void => quitSoon(() => app.quit())

// [전송 끝나면 끄기]의 기다림
const drain = createDrain(work, quitAgain, quitDrainPollMs, () => sendToWindows(EVENTS.quitChanged))

const unsaved = createUnsavedGuard(quitAgain, quitSilentMs, (reason) => busyFor(reason, platform().os, work()), () => drain.start())

const showOn =
  (window?: BrowserWindow): ShowQuestion =>
  async (question) =>
    (window ? await dialog.showMessageBox(window, question) : await dialog.showMessageBox(question)).response

const guarded = (window: BrowserWindow): GuardedWindow => ({
  id: window.webContents.id,
  ask: (reason) => {
    drain.mark()
    sendTo(window.webContents, IPC.quitAsk, reason)
  },
  askOs: (reason, names) => askSilent(showOn(window), reason, names, work, platform().os),
  close: () => window.close()
})

const windowless = createWindowless(showOn(), work, drain, quitAgain)

function handleUnsaved(): void {
  ipcMain.on(IPC.unsaved, (event, names: unknown) => {
    if (!fromOurWindow(event) || !Array.isArray(names) || names.length > unsavedNamesMax) return
    unsaved.report(event.sender.id, names.filter((name): name is string => typeof name === 'string'))
  })
  ipcMain.on(IPC.quitAnswer, (event, answer: unknown) => {
    if (!fromOurWindow(event) || (answer !== 'seen' && answer !== 'cancel' && answer !== 'proceed' && answer !== 'later')) return
    unsaved.answer(event.sender.id, answer)
  })
}

/** 지금 창에 입힌 테마 */
let theme: ThemeName = 'dark'

// 맥의 화면 모드와 상관없이 창 버튼과 창 바탕이 앱 테마를 따른다
function applyTheme(next: ThemeName): void {
  theme = next
  nativeTheme.themeSource = next
  for (const window of BrowserWindow.getAllWindows()) {
    window.setBackgroundColor(WINDOW_BACKGROUND[next])
    if (platform().os !== 'mac') window.setTitleBarOverlay(titleBarOverlay(next))
  }
}

function handleOverview(): void {
  ipcMain.on(IPC.overviewNow, (event, serverId: unknown) => {
    event.returnValue = fromOurWindow(event) ? services.monitorViews.now(serverId) : null
  })
}

function handleTheme(): void {
  ipcMain.on(IPC.initialTheme, (event) => {
    const fullScreen = BrowserWindow.fromWebContents(event.sender)?.isFullScreen() === true
    event.returnValue = fromOurWindow(event) ? { theme, os: shownOs(app.isPackaged), testData: useTestCipher(), fullScreen } : null
  })
  ipcMain.on(IPC.setTheme, (event, next: unknown, remember: unknown) => {
    if (!fromOurWindow(event)) return
    if (next !== 'dark' && next !== 'light') return
    applyTheme(next)
    // 예시 데이터는 설정을 화면이 갖고 있어서, 켤 때의 첫 색만 따로 적어 둔다
    if (MOCK && remember === true && savedTheme() !== next) {
      void services.data.settings.update({ general: { theme: next } })
    }
  })
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: windowWidthPx,
    height: windowHeightPx,
    minWidth: windowMinWidthPx,
    minHeight: windowMinHeightPx,
    show: false,
    backgroundColor: WINDOW_BACKGROUND[theme],
    ...windowChrome(platform().os, theme),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  window.once('ready-to-show', () => window.show())
  const id = window.webContents.id
  watchRenderer(window, (parent, options) => dialog.showMessageBox(parent, options), () => unsaved.holds(id))
  watchFullScreen(window, (fullScreen) => sendTo(window.webContents, IPC.fullScreen, fullScreen))
  const block = (event: { preventDefault(): void }): void => {
    if (unsaved.blocksClose(guarded(window))) event.preventDefault()
  }
  // 가리거나 접은 창은 "보고 있는 것"이 아니다
  for (const event of ['show', 'hide', 'minimize', 'restore'] as const) window.on(event as 'show', () => {
    services.monitorViews.visibility(id)
    services.containerViews.visibility(id)
  })
  window.on('close', block)
  // Windows의 로그아웃·종료
  window.on('query-session-end', (event) => {
    if (unsaved.blocksQuit([guarded(window)], 'logout')) event.preventDefault()
  })

  void window.loadURL(DEV_URL ?? APP_INDEX)
}

// 바깥 주소로 이동하기, 새 창 열기, webview 붙이기를 막는다
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => {
    // 같은 주소를 다시 읽는 것(개발 때 전체 새로 고침)만 허용
    if (event.url !== contents.getURL()) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  const gate = createPasteGate()
  pasteGates.set(contents, gate)
  const pressGate = createPasteGate()
  pressGates.set(contents, pressGate)
  contents.on('input-event', (_input, { type }) => {
    gate.saw(type)
    pressGate.saw(type)
  })
  // 새로 고치거나 창을 닫으면 그 화면이 시작한 확인과 키 추가는 볼 사람이 없다
  const { id } = contents
  const cancelChecks = (): void => {
    services.checks.cancelOwner(id)
    services.data.keys.cancelAdd(id)
    services.terminals.closeOwner(id)
    services.monitorViews.closeOwner(id)
    services.containerViews.closeOwner(id)
    services.portAsks.closeOwner(id)
    services.transfers.lookCancelAll()
  }
  contents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return
    cancelChecks()
    unsaved.forget(id)
  })
  const gone = (): void => {
    cancelChecks()
    unsaved.forget(id)
  }
  contents.on('render-process-gone', gone)
  contents.once('destroyed', gone)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

void app.whenReady().then(() => {
  // 카메라, 위치 같은 권한은 쓰지 않는다
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false)
  })
  // 묻는 것(navigator.permissions)도. 없으면 clipboard-read가 허용으로 보인다
  session.defaultSession.setPermissionCheckHandler(() => false)

  // 창을 만들기 전에 지난번 테마를 입힌다
  applyTheme(savedTheme())
  handleTheme()
  handleOverview()
  handleCopyText()
  handleZoom()
  handleEdit()
  handleUnsaved()
  services.listen(fromOurWindow, quitChannels(drain))
  installAppMenu(shownOs(app.isPackaged))
  serveApp(RENDERER_DIR)
  createWindow()
  // 창이 먼저 뜨고 그 뒤에 자동 연결을 시작한다
  services.pool.start()
  watchPower(
    () => {
      services.pool.sleep()
      services.monitorPower.sleep()
    },
    () => {
      services.pool.wake()
      services.monitorPower.wake()
    }
  )
  if (adminForgetOnLock) watchLock(services.files.forgetAdmin)
  // 컨테이너의 관리자 통로는 설정과 관계없이 잠그면 닫는다
  watchScreenLock(services.monitorPower.lockScreen, services.monitorPower.unlockScreen)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (platform().os !== 'mac') app.quit()
})

// 저장 안 한 파일이 있으면 화면에 묻고 나서 끈다. 창을 닫기 전, will-quit의 정리 전이다
app.on('before-quit', (event) => {
  if (blocksAppQuit(BrowserWindow.getAllWindows(), platform().os, (windows) => unsaved.blocksQuit(windows.map(guarded)), windowless.blocks)) event.preventDefault()
})

// 쓰던 파일은 끝까지 쓰고 끈다
app.on('will-quit', (event) => {
  windowless.leaving()
  drain.stop()
  // 연결을 닫기 전에 읽기를 그만둔다
  services.monitorPower.stop()
  services.terminals.closeAll()
  services.files.closeAll()
  services.transfers.closeAll()
  services.pool.closeAll()
  services.checks.cancelAll()
  // 그만둔 명령의 기록까지 위에서 줄에 섰다
  const { data, commandLog, transfers, history } = services
  flushBeforeQuit(
    event,
    [
      { busy: () => data.busy, idle: () => data.idle() },
      { busy: () => commandLog.busy, idle: () => commandLog.idle() },
      { busy: () => history.busy, idle: () => history.idle() },
      { busy: () => transfers.saving, idle: () => transfers.idle() }
    ],
    () => app.quit()
  )
})

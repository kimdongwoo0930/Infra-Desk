import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  nativeTheme,
  session,
  type IpcMainEvent,
  type IpcMainInvokeEvent
} from 'electron'
import { COPY_MAX_LENGTH, IPC, type ThemeName } from '../shared/bridge'
import { installAppMenu } from './appMenu'
import { createStore } from './dataIpc'
import { MOCK, userDataDir } from './env'
import { platform } from './platform'
import { serveIndexWithNonce } from './rendererFile'

// 예전 Swing 앱의 "InfraDesk" 폴더와 겹치지 않게, 앱이 준비되기 전에 정한다
app.setPath('userData', userDataDir())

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
const store = createStore(() => applyTheme(savedTheme()))
const savedTheme = (): ThemeName => store.data.settings.get().general.theme ?? 'dark'

const INDEX_HTML = join(__dirname, '../renderer/index.html')

// 화면이 그려지기 전에 보이는 색. tokens.json의 bg와 같은 값
const WINDOW_BACKGROUND: Record<ThemeName, string> = { dark: '#141415', light: '#F4F4F2' }

// 상단 바(44px) 안에서 창 버튼이 세로 가운데에 오는 위치
const TRAFFIC_LIGHT_POSITION = { x: 16, y: 15 }

// 우리 창의 최상위 화면이 보낸 것만 받는다
const fromOurWindow = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
  BrowserWindow.fromWebContents(event.sender) !== null && event.senderFrame === event.sender.mainFrame

// 화면은 클립보드 권한이 없어서 main이 대신 넣는다
function handleCopyText(): void {
  ipcMain.on(IPC.copyText, (event, text: unknown) => {
    if (!fromOurWindow(event) || typeof text !== 'string' || text.length > COPY_MAX_LENGTH) return
    clipboard.writeText(text)
  })
}

/** 지금 창에 입힌 테마 */
let theme: ThemeName = 'dark'

// 맥의 화면 모드와 상관없이 창 버튼과 창 바탕이 앱 테마를 따른다
function applyTheme(next: ThemeName): void {
  theme = next
  nativeTheme.themeSource = next
  for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(WINDOW_BACKGROUND[next])
}

function handleTheme(): void {
  ipcMain.on(IPC.initialTheme, (event) => {
    event.returnValue = fromOurWindow(event) ? { theme, os: platform().os } : null
  })
  ipcMain.on(IPC.setTheme, (event, next: unknown, remember: unknown) => {
    if (!fromOurWindow(event)) return
    if (next !== 'dark' && next !== 'light') return
    applyTheme(next)
    // 예시 데이터는 설정을 화면이 갖고 있어서, 켤 때의 첫 색만 따로 적어 둔다
    if (MOCK && remember === true && savedTheme() !== next) {
      void store.data.settings.update({ general: { theme: next } })
    }
  })
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: WINDOW_BACKGROUND[theme],
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: TRAFFIC_LIGHT_POSITION,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  window.once('ready-to-show', () => window.show())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(INDEX_HTML)
  }
}

// 바깥 주소로 이동하기, 새 창 열기, webview 붙이기를 막는다
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => {
    // 같은 주소를 다시 읽는 것(개발 때 전체 새로 고침)만 허용
    if (event.url !== contents.getURL()) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

void app.whenReady().then(() => {
  // 카메라, 위치 같은 권한은 쓰지 않는다
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false)
  })

  // 창을 만들기 전에 지난번 테마를 입힌다
  applyTheme(savedTheme())
  handleTheme()
  handleCopyText()
  store.listen(fromOurWindow)
  installAppMenu()
  serveIndexWithNonce(INDEX_HTML)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (platform().os !== 'mac') app.quit()
})

// 쓰던 파일은 끝까지 쓰고 끈다
app.on('will-quit', (event) => {
  if (!store.data.busy) return
  event.preventDefault()
  void store.data.idle().finally(() => app.quit())
})

import { join } from 'node:path'
import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, session, type IpcMainEvent } from 'electron'
import { COPY_MAX_LENGTH, IPC } from '../shared/bridge'
import { installAppMenu } from './appMenu'
import { serveIndexWithNonce } from './rendererFile'

// 예전 Swing 앱의 "InfraDesk" 폴더와 겹치지 않게, 앱이 준비되기 전에 정한다
app.setPath('userData', join(app.getPath('appData'), 'InfraDesk-App'))

const INDEX_HTML = join(__dirname, '../renderer/index.html')

// 화면이 그려지기 전에 보이는 색. tokens.json의 다크 bg와 같은 값
const WINDOW_BACKGROUND = '#141415'

// 상단 바(44px) 안에서 창 버튼이 세로 가운데에 오는 위치
const TRAFFIC_LIGHT_POSITION = { x: 16, y: 15 }

// 우리 창의 최상위 화면이 보낸 것만 받는다
const fromOurWindow = (event: IpcMainEvent): boolean =>
  BrowserWindow.fromWebContents(event.sender) !== null && event.senderFrame === event.sender.mainFrame

// 화면은 클립보드 권한이 없어서 main이 대신 넣는다
function handleCopyText(): void {
  ipcMain.on(IPC.copyText, (event, text: unknown) => {
    if (!fromOurWindow(event) || typeof text !== 'string' || text.length > COPY_MAX_LENGTH) return
    clipboard.writeText(text)
  })
}

// 맥이 라이트 모드여도 뒤에 있는 창의 창 버튼이 앱 테마에 맞게 보이도록 한다
function handleNativeTheme(): void {
  ipcMain.on(IPC.setNativeTheme, (event, theme: unknown) => {
    if (!fromOurWindow(event)) return
    if (theme !== 'dark' && theme !== 'light') return
    nativeTheme.themeSource = theme
  })
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: WINDOW_BACKGROUND,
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

  // 화면이 테마를 알려주기 전에는 다크
  nativeTheme.themeSource = 'dark'
  handleNativeTheme()
  handleCopyText()
  installAppMenu()
  serveIndexWithNonce(INDEX_HTML)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

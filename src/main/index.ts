import { join } from 'node:path'
import { app, BrowserWindow, session } from 'electron'

// 예전 Swing 앱의 "InfraDesk" 폴더와 겹치지 않게, 앱이 준비되기 전에 정한다
app.setPath('userData', join(app.getPath('appData'), 'InfraDesk-App'))

// 화면이 그려지기 전에 보이는 색. tokens.json의 다크 bg와 같은 값
const WINDOW_BACKGROUND = '#141415'

// 상단 바(44px) 안에서 창 버튼이 세로 가운데에 오는 위치
const TRAFFIC_LIGHT_POSITION = { x: 16, y: 15 }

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
    void window.loadFile(join(__dirname, '../renderer/index.html'))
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

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

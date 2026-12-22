// main의 저장소를 만들고 화면에 연다
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { EVENTS } from '../shared/bridge'
import type { Problem } from '../shared/models/app'
import { homeDir, useTestCipher } from './env'
import { createHandlers } from './ipc/handlers'
import { tildify } from './paths'
import { safeStorageCipher } from './safeStorageCipher'
import { sendToWindows } from './send'
import { createData, type DataService } from './store/dataService'
import { testCipher } from './store/testCipher'

export function createStore(onSettings: () => void) {
  /** 화면이 아직 안 가져간 것 */
  let problems: Problem[] = []
  if (useTestCipher()) console.warn('시험용 암호화를 써요. 키체인은 쓰지 않아요')

  const data: DataService = createData({
    dir: app.getPath('userData'),
    home: homeDir(),
    cipher: useTestCipher() ? testCipher : safeStorageCipher,
    report: (problem) => {
      problems.push(problem)
      sendToWindows(EVENTS.problemsChanged)
    }
  })

  const handlers = createHandlers({
    data,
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
    settingsChanged: () => {
      onSettings()
      sendToWindows(EVENTS.settingsChanged, data.settings.get())
    }
  })

  function listen(fromOurWindow: (event: IpcMainInvokeEvent) => boolean): void {
    for (const [channel, handle] of Object.entries(handlers)) {
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        if (!fromOurWindow(event)) throw new Error('허용하지 않는 요청이에요')
        return handle(...args)
      })
    }
  }

  return { data, listen }
}

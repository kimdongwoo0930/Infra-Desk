// 저장소와 연결 확인 서비스를 만들고 화면에 연다
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, webContents, type IpcMainInvokeEvent } from 'electron'
import { EVENTS, type InvokeChannel } from '../../shared/bridge/bridge'
import type { Problem } from '../../shared/models/app'
import { createCheckService } from '../ssh/check/service'
import { homeDir, useTestCipher } from '../system/env'
import { createHandlers } from './handlers'
import { tildify } from '../system/paths'
import { platform } from '../system/platform'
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
    report
  })

  const checks = createCheckService({
    data,
    os: platform().os,
    home: homeDir,
    agentSocket: () => defaultAgentSocket(platform().os, process.env),
    openExternal: (url) => shell.openExternal(url),
    send: (owner, check) => sendTo(webContents.fromId(owner), EVENTS.checkChanged, check),
    statusesChanged: (all) => sendToWindows(EVENTS.statusesChanged, all),
    dataChanged: () => sendToWindows(EVENTS.dataChanged),
    report
  })

  const handlers = createHandlers({
    data,
    checks,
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
    for (const channel of Object.keys(handlers(0)) as InvokeChannel[]) {
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        if (!fromOurWindow(event)) throw new Error('허용하지 않는 요청이에요')
        return handlers(event.sender.id)[channel](...args)
      })
    }
  }

  return { data, checks, listen }
}

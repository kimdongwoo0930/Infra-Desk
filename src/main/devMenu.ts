import { BrowserWindow, Menu } from 'electron'
import { DEV_SCENARIO_CHANNEL, DEV_SCENARIOS } from '../shared/dev'

export function installDevMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      // 기본 메뉴(복사·붙여넣기, 종료 등)는 그대로 둔다
      { role: 'appMenu' },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        label: '개발',
        submenu: DEV_SCENARIOS.map(({ id, label }) => ({
          label,
          type: 'radio' as const,
          checked: id === 'normal',
          click: () => {
            for (const window of BrowserWindow.getAllWindows()) {
              window.webContents.send(DEV_SCENARIO_CHANNEL, id)
            }
          }
        }))
      }
    ])
  )
}

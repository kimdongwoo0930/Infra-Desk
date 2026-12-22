import { BrowserWindow, Menu } from 'electron'
import {
  DEV_GALLERY_CHANNEL,
  DEV_GALLERY_LABEL,
  DEV_SCENARIO_CHANNEL,
  DEV_SCENARIOS
} from '../shared/dev'

function sendToWindows(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, ...args)
}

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
        submenu: [
          { label: DEV_GALLERY_LABEL, click: () => sendToWindows(DEV_GALLERY_CHANNEL) },
          { type: 'separator' as const },
          ...DEV_SCENARIOS.map(({ id, label }) => ({
            label,
            type: 'radio' as const,
            checked: id === 'normal',
            click: () => sendToWindows(DEV_SCENARIO_CHANNEL, id)
          }))
        ]
      }
    ])
  )
}

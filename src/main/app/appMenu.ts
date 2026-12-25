import { Menu } from 'electron'
import { IPC } from '../../shared/bridge/bridge'
import type { Os } from '../../shared/config/os'
import { devMenu } from '../dev/devMenu'
import { sendToWindows } from '../ipc/send'
import { menuTemplate } from './menuTemplate'

export function installAppMenu(os: Os): void {
  // 새로고침과 개발자 도구는 개발 실행에만 둔다
  const template = menuTemplate(os, {
    send: (command) => sendToWindows(IPC.menuCommand, command),
    developer: import.meta.env.DEV,
    extra: import.meta.env.DEV ? [devMenu()] : []
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

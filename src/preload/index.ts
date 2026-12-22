import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type PreloadBridge } from '../shared/bridge'
import { MENU_COMMANDS, type MenuCommand } from '../shared/menu'
import { exposeDevBridge } from './dev'

// renderer에 허용할 것만 여기에 더한다
const bridge: PreloadBridge = {
  setNativeTheme: (theme) => ipcRenderer.send(IPC.setNativeTheme, theme),
  copyText: (text) => ipcRenderer.send(IPC.copyText, text),
  onMenuCommand: (cb) => {
    const listener = (_event: IpcRendererEvent, command: MenuCommand): void => {
      if (MENU_COMMANDS.includes(command)) cb(command)
    }
    ipcRenderer.on(IPC.menuCommand, listener)
    return () => ipcRenderer.removeListener(IPC.menuCommand, listener)
  }
}

contextBridge.exposeInMainWorld('api', bridge)

if (import.meta.env.DEV) exposeDevBridge()

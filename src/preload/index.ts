import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type PreloadBridge } from '../shared/bridge'
import { exposeDevBridge } from './dev'

// renderer에 허용할 것만 여기에 더한다
const bridge: PreloadBridge = {
  setNativeTheme: (theme) => ipcRenderer.send(IPC.setNativeTheme, theme)
}

contextBridge.exposeInMainWorld('api', bridge)

if (import.meta.env.DEV) exposeDevBridge()

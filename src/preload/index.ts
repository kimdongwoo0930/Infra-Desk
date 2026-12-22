import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type PreloadBridge } from '../shared/bridge'

// renderer에 허용할 것만 여기에 더한다
const bridge: PreloadBridge = {
  setNativeTheme: (theme) => ipcRenderer.send(IPC.setNativeTheme, theme)
}

contextBridge.exposeInMainWorld('api', bridge)

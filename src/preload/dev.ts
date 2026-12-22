import type { ThemeName } from '../shared/bridge'
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  DEV_GALLERY_CHANNEL,
  DEV_SCENARIO_CHANNEL,
  DEV_THEME_CHANNEL,
  type DevBridge,
  type DevScenario
} from '../shared/dev'

export function exposeDevBridge(): void {
  const bridge: DevBridge = {
    onScenario: (cb) => {
      const listener = (_event: IpcRendererEvent, scenario: DevScenario): void => cb(scenario)
      ipcRenderer.on(DEV_SCENARIO_CHANNEL, listener)
      return () => ipcRenderer.removeListener(DEV_SCENARIO_CHANNEL, listener)
    },
    onTheme: (cb) => {
      const listener = (_event: IpcRendererEvent, theme: ThemeName): void => cb(theme)
      ipcRenderer.on(DEV_THEME_CHANNEL, listener)
      return () => ipcRenderer.removeListener(DEV_THEME_CHANNEL, listener)
    },
    onGallery: (cb) => {
      const listener = (): void => cb()
      ipcRenderer.on(DEV_GALLERY_CHANNEL, listener)
      return () => ipcRenderer.removeListener(DEV_GALLERY_CHANNEL, listener)
    }
  }
  contextBridge.exposeInMainWorld('dev', bridge)
}

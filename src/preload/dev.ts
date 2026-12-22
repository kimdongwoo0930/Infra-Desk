import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { DEV_SCENARIO_CHANNEL, type DevBridge, type DevScenario } from '../shared/dev'

export function exposeDevBridge(): void {
  const bridge: DevBridge = {
    onScenario: (cb) => {
      const listener = (_event: IpcRendererEvent, scenario: DevScenario): void => cb(scenario)
      ipcRenderer.on(DEV_SCENARIO_CHANNEL, listener)
      return () => ipcRenderer.removeListener(DEV_SCENARIO_CHANNEL, listener)
    }
  }
  contextBridge.exposeInMainWorld('dev', bridge)
}

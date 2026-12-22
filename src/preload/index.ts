import { contextBridge } from 'electron'

// renderer에 허용할 것만 여기에 더한다. 아직 IPC는 없다
contextBridge.exposeInMainWorld('api', {})

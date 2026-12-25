import type { ThemeName } from '../bridge/bridge'

/** 저장하는 설정. 단위는 화면에 보이는 그대로이고 이름에 단위를 붙인다 */
export interface Settings {
  version: 2
  general: {
    theme: ThemeName | null // null이면 첫 실행 화면
    leftPanel: boolean
    rightPanel: boolean
    leftWidth: number
    rightWidth: number
    restoreSession: boolean
    updateCheckHours: number
  }
  servers: { checkTimeoutSec: number; idleCloseMin: number; retryMaxMin: number }
  terminal: { fontSizePx: number; useTmux: boolean; cleanupHours: number; suggestTmux: boolean }
  files: {
    showHidden: boolean
    editMaxMB: number
    downloadDir: string
    onSameName: 'ask' | 'overwrite' | 'skip' | 'rename'
  }
  monitoring: { normalMin: number; watchingSec: number; keepDays: number }
  containers: { refreshSec: number; logLines: number; maskEnv: boolean }
  confirm: {
    closeTerminal: boolean
    closeUnsaved: boolean
    stopContainer: boolean
    composeRedeploy: boolean
  }
  data: { keepLogDays: number }
}

export const DEFAULT_SETTINGS: Settings = {
  version: 2,
  general: {
    theme: null,
    leftPanel: true,
    rightPanel: true,
    leftWidth: 240,
    rightWidth: 300,
    restoreSession: true,
    updateCheckHours: 6
  },
  servers: { checkTimeoutSec: 10, idleCloseMin: 5, retryMaxMin: 5 },
  terminal: { fontSizePx: 13, useTmux: true, cleanupHours: 12, suggestTmux: true },
  files: { showHidden: true, editMaxMB: 10, downloadDir: '~/Downloads', onSameName: 'ask' },
  monitoring: { normalMin: 1, watchingSec: 5, keepDays: 7 },
  containers: { refreshSec: 5, logLines: 500, maskEnv: true },
  confirm: { closeTerminal: true, closeUnsaved: true, stopContainer: true, composeRedeploy: true },
  data: { keepLogDays: 30 }
}

import type { ThemeName } from '../bridge/bridge'

/** 저장하는 설정. 단위는 화면에 보이는 그대로이고 이름에 단위를 붙인다 */
export interface Settings {
  version: 8
  general: {
    theme: ThemeName | null // null이면 첫 실행 화면
    leftPanel: boolean
    rightPanel: boolean
    leftWidth: number
    rightWidth: number
    restoreSession: boolean
    /** 홈의 "모든 서버"를 보는 방식 */
    homeView: 'table' | 'cards'
    updateCheckHours: number
  }
  servers: { checkTimeoutSec: number; idleCloseMin: number; retryMaxMin: number; keepaliveSec: number }
  terminal: { fontSizePx: number; useTmux: boolean; cleanupHours: number; suggestTmux: boolean }
  files: {
    showHidden: boolean
    editMaxMB: number
    downloadDir: string
    /** 맥에서만. 받은 파일에 "인터넷에서 받음" 표시를 붙인다 */
    markDownloads: boolean
    onSameName: 'ask' | 'overwrite' | 'skip' | 'rename'
  }
  monitoring: {
    normalMin: number
    watchingSec: number
    keepDays: number
    /** "확인할 것"이 켜지는 선(%) */
    cpuCheckPercent: number
    memoryCheckPercent: number
    diskCheckPercent: number
  }
  containers: {
    refreshSec: number
    logLines: number
    maskEnv: boolean
    /** 컨테이너 탭을 보는 방식 */
    view: 'list' | 'cards' | 'board'
  }
  confirm: {
    closeTerminal: boolean
    closeUnsaved: boolean
    stopContainer: boolean
    composeRedeploy: boolean
  }
  data: { keepLogDays: number }
}

// 설정의 기본값과 범위. 사용자가 바꾼 값은 settings.json에 있다
import type { Settings } from '../models/settings'

/** 처음 켰을 때의 값. 바꿔도 이미 저장한 설정은 그대로다 */
export const DEFAULT_SETTINGS: Settings = {
  version: 8,
  general: {
    theme: null,
    leftPanel: true,
    rightPanel: true,
    leftWidth: 240,
    rightWidth: 300,
    restoreSession: true,
    homeView: 'table',
    updateCheckHours: 6
  },
  servers: { checkTimeoutSec: 10, idleCloseMin: 5, retryMaxMin: 5, keepaliveSec: 30 },
  terminal: { fontSizePx: 13, useTmux: true, cleanupHours: 12, suggestTmux: true },
  files: { showHidden: true, editMaxMB: 10, downloadDir: '~/Downloads', markDownloads: true, onSameName: 'ask' },
  monitoring: { normalMin: 1, watchingSec: 5, keepDays: 7, cpuCheckPercent: 90, memoryCheckPercent: 90, diskCheckPercent: 90 },
  containers: { refreshSec: 5, logLines: 500, maskEnv: true, view: 'list' },
  confirm: { closeTerminal: true, closeUnsaved: true, stopContainer: true, composeRedeploy: true },
  data: { keepLogDays: 30 }
}

/** 숫자 설정의 범위 [가장 작은 값, 가장 큰 값] (정수만). 넓히면 설정 화면에서 그만큼 더 넣을 수 있다 */
export const SETTING_RANGES = {
  'general.leftWidth': [200, 360],
  'general.rightWidth': [240, 480],
  'servers.checkTimeoutSec': [3, 60],
  'servers.idleCloseMin': [1, 60],
  'servers.retryMaxMin': [1, 60],
  'servers.keepaliveSec': [10, 300],
  'terminal.fontSizePx': [10, 24],
  'terminal.cleanupHours': [1, 168],
  'files.editMaxMB': [1, 100],
  'monitoring.normalMin': [1, 60],
  'monitoring.watchingSec': [2, 60],
  'monitoring.keepDays': [1, 90],
  'monitoring.cpuCheckPercent': [50, 99],
  'monitoring.memoryCheckPercent': [50, 99],
  'monitoring.diskCheckPercent': [50, 99],
  'containers.refreshSec': [2, 60],
  'containers.logLines': [100, 5000],
  'data.keepLogDays': [1, 365]
} as const satisfies Record<string, readonly [number, number]>

/** 업데이트 확인 간격으로 고를 수 있는 시간. 늘리거나 줄이면 설정의 선택지가 바뀐다 */
export const UPDATE_CHECK_HOURS = [1, 3, 6, 12, 24]

/** 응답 없는 서버를 다시 확인하기까지의 분. 뒤로 갈수록 뜸해진다. 늘리면 늦게 다시 본다 */
export const retryStepsMin = [1, 2, 5, 10, 20, 40, 60]

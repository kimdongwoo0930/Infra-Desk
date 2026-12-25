// 개발 실행에만 붙는 메뉴. 빌드한 앱에서는 통째로 빠진다
import type { MenuItemConstructorOptions } from 'electron'
import {
  DEV_GALLERY_CHANNEL,
  DEV_GALLERY_LABEL,
  DEV_SCENARIO_CHANNEL,
  DEV_SCENARIOS
} from '../../shared/config/dev'
import { MOCK } from '../system/env'
import { sendToWindows } from '../ipc/send'

export function devMenu(): MenuItemConstructorOptions {
  return {
    label: '개발',
    submenu: [
      { label: DEV_GALLERY_LABEL, click: () => sendToWindows(DEV_GALLERY_CHANNEL) },
      // 상태 바꾸기는 예시 데이터에서만
      ...(MOCK ? scenarios() : [])
    ]
  }
}

const scenarios = (): MenuItemConstructorOptions[] => [
  { type: 'separator' },
  ...DEV_SCENARIOS.map(({ id, label }) => ({
    label,
    type: 'radio' as const,
    checked: id === 'normal',
    click: () => sendToWindows(DEV_SCENARIO_CHANNEL, id)
  }))
]

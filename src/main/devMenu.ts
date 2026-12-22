// 개발 실행에만 붙는 메뉴. 빌드한 앱에서는 통째로 빠진다
import type { MenuItemConstructorOptions } from 'electron'
import {
  DEV_GALLERY_CHANNEL,
  DEV_GALLERY_LABEL,
  DEV_SCENARIO_CHANNEL,
  DEV_SCENARIOS,
  DEV_THEME_CHANNEL
} from '../shared/dev'
import { sendToWindows } from './send'

export function devMenu(): MenuItemConstructorOptions {
  return {
    label: '개발',
    submenu: [
      { label: DEV_GALLERY_LABEL, click: () => sendToWindows(DEV_GALLERY_CHANNEL) },
      { type: 'separator' },
      // 5단계에서 설정 화면이 생기면 지운다
      { label: '다크', click: () => sendToWindows(DEV_THEME_CHANNEL, 'dark') },
      { label: '라이트', click: () => sendToWindows(DEV_THEME_CHANNEL, 'light') },
      { type: 'separator' },
      ...DEV_SCENARIOS.map(({ id, label }) => ({
        label,
        type: 'radio' as const,
        checked: id === 'normal',
        click: () => sendToWindows(DEV_SCENARIO_CHANNEL, id)
      }))
    ]
  }
}

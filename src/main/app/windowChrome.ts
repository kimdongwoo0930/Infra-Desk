// 창 버튼. 맥은 신호등, 다른 OS는 OS가 그리는 최소화·최대화·닫기를 상단 바 위에 겹친다
import type { BrowserWindow, BrowserWindowConstructorOptions, TitleBarOverlay } from 'electron'
import type { ThemeName } from '../../shared/bridge/bridge'
import type { Os } from '../../shared/config/os'
import { titleBarColors, titleBarOverlayHeightPx, trafficLightPosition } from '../config/app'

export const titleBarOverlay = (theme: ThemeName): TitleBarOverlay => ({ ...titleBarColors[theme], height: titleBarOverlayHeightPx })

export const windowChrome = (
  os: Os,
  theme: ThemeName
): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'trafficLightPosition' | 'titleBarOverlay'> =>
  os === 'mac' ? { titleBarStyle: 'hiddenInset', trafficLightPosition } : { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay(theme) }

/** 전체 화면에서는 창 버튼이 사라진다. 화면은 이것을 스스로 알 수 없어(Windows) main이 알려 준다 */
export function watchFullScreen(window: Pick<BrowserWindow, 'on'>, tell: (fullScreen: boolean) => void): void {
  window.on('enter-full-screen', () => tell(true))
  window.on('leave-full-screen', () => tell(false))
}

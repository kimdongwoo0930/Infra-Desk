// 단축키로 바꾸는 터미널 글자 크기. 설정의 "글자 크기"와 같은 값이라 모든 탭에 같이 적용된다
import { DEFAULT_SETTINGS, SETTING_RANGES } from '../../../../shared/config/settings'
import { changeSettings, useData } from '../../stores/data'
import { useUi } from '../../stores/ui'

/** 키보드로 치는 곳이 터미널인지 */
export const terminalFocused = (): boolean => document.activeElement?.closest('.xterm') != null

/** step은 1px씩, 0은 기본값 */
export function changeFontSize(step: -1 | 0 | 1): void {
  const now = useData.getState().settings?.terminal.fontSizePx
  if (now === undefined) return
  const [min, max] = SETTING_RANGES['terminal.fontSizePx']
  const next = step === 0 ? DEFAULT_SETTINGS.terminal.fontSizePx : Math.min(max, Math.max(min, now + step))
  if (next !== now) changeSettings(() => ({ terminal: { fontSizePx: next } }))
  // 끝까지 가서 그대로여도 지금 크기를 알린다
  useUi.setState((s) => ({ fontNotice: s.fontNotice + 1 }))
}

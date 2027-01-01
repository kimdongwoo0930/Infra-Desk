// 붙여넣기는 사용자가 방금 누른 것이 있을 때만. 붙여넣으면 클립보드의 글이 화면에 들어가서,
// 화면이 뚫렸을 때 사용자가 누르지 않아도 계속 읽어 갈 수 있다
import { pasteAfterInputMs } from '../config/app'

/** 누른 것. 마우스를 움직이거나 휠을 돌리는 것은 아니다 */
const PRESSES = new Set(['rawKeyDown', 'keyDown', 'mouseDown', 'mouseUp', 'gestureTap', 'touchEnd'])

export const isPress = (type: string): boolean => PRESSES.has(type)

export function createPasteGate(now: () => number = () => performance.now(), withinMs = pasteAfterInputMs) {
  let pressed = -Infinity
  return {
    /** webContents의 'input-event'. 화면의 스크립트는 만들 수 없다 */
    saw(type: string): void {
      if (PRESSES.has(type)) pressed = now()
    },
    /** 창에 포커스가 있고 누른 지 얼마 안 됐으면 true. 한 번 누른 것으로는 한 번만 */
    take(focused: boolean): boolean {
      if (!focused || now() - pressed > withinMs) return false
      pressed = -Infinity
      return true
    }
  }
}

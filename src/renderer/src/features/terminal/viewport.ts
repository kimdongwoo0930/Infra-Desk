// xterm.js 6.0.0의 스크롤 자리 맞춤 두 곳을 감싼다. 둘 다 맨 아래를 보고 있었는데 위에 멈춰 새 출력을 따라가지 않게 만든다.
// - 가려진 탭은 화면 높이의 갱신이 미뤄진 채로 자리를 먼저 맞춘다. 앞 높이에 잘린 자리를 "사용자가 올렸다"로 받아들인다
//   (숨은 탭의 글자 크기를 바꾸면 늘 그랬다). 자리를 맞추는 동안의 알림은 버퍼에 돌려보내지 않는다
// - 크기가 바뀐 뒤의 맞춤이 앞에 적어 둔 줄 번호를 그대로 써서 자리를 옮기지 않는다. 지금 버퍼의 줄로 하게 한다
import type { Terminal } from '@xterm/xterm'

interface Viewport {
  queueSync(ydisp?: number): void
  _handleScroll(event: unknown): void
  _latestYDisp?: number
  _isSyncing: boolean
}

/** open한 뒤에 부른다 */
export function patchViewport(terminal: Terminal): void {
  const viewport = (terminal as unknown as { _core: { _viewport?: Viewport } })._core._viewport
  if (typeof viewport?.queueSync !== 'function' || typeof viewport._handleScroll !== 'function' || typeof viewport._isSyncing !== 'boolean') {
    throw new Error('xterm.js의 스크롤이 6.0.0과 달라요')
  }
  const queue = viewport.queueSync.bind(viewport)
  viewport.queueSync = (ydisp) => {
    if (ydisp === undefined) viewport._latestYDisp = undefined
    queue(ydisp)
  }
  const scrolled = viewport._handleScroll.bind(viewport)
  viewport._handleScroll = (event) => {
    if (!viewport._isSyncing) scrolled(event)
  }
}

// 서버가 보내는 글은 믿지 않는다. 화면 밖에 손대는 요청은 읽고 버린다
import type { Terminal } from '@xterm/xterm'

/**
 * 0·1·2 창 제목, 8 링크(xterm의 기본은 누르면 물어보고 연다), 52 클립보드.
 * 창 조작(CSI t)은 xterm의 기본이 모두 꺼짐이라 따로 막지 않는다
 */
export const IGNORED_OSC = [0, 1, 2, 8, 52]

export function ignoreServerRequests(terminal: Pick<Terminal, 'parser'>): void {
  for (const code of IGNORED_OSC) terminal.parser.registerOscHandler(code, () => true)
}

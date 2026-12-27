// tmux로 연 터미널에서 더 버리는 것. 셸의 질의에는 tmux가 이미 답해서, xterm의 답까지 가면 셸에 두 번 들어간다.
// 마우스와 포커스 알림은 답이 아니라서 그대로 간다
import type { IDisposable, Terminal } from '@xterm/xterm'

const CSI = [
  { final: 'c' }, // 장치 속성
  { prefix: '>', final: 'c' },
  { prefix: '=', final: 'c' },
  { final: 'n' }, // 상태, 커서 자리
  { prefix: '?', final: 'n' },
  { intermediates: '$', final: 'p' }, // 모드가 켜졌는지
  { prefix: '?', intermediates: '$', final: 'p' },
  { prefix: '>', final: 'q' } // 터미널 이름
]

/** 4 팔레트, 10·11·12 글자·바탕·커서 색. 묻는 것(?)만 버리고 바꾸는 것은 넘긴다 */
const COLORS = [4, 10, 11, 12]

/** 돌려준 것을 dispose하면 다시 답한다 (같은 탭이 일반 셸로 다시 열릴 때) */
export function ignoreTmuxQueries(terminal: Pick<Terminal, 'parser'>): IDisposable {
  const { parser } = terminal
  const handlers = [
    ...CSI.map((id) => parser.registerCsiHandler(id, () => true)),
    parser.registerEscHandler({ final: 'Z' }, () => true),
    parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true),
    ...COLORS.map((code) => parser.registerOscHandler(code, (data) => data.split(';').includes('?')))
  ]
  return { dispose: () => handlers.forEach((handler) => handler.dispose()) }
}

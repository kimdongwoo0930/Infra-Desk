// 화면에만 있는 상태. 왼쪽 목록과 가운데 탭 줄이 같은 ServerTabs를 읽는다
export type View =
  | { kind: 'home' }
  | { kind: 'add-server' }
  | { kind: 'settings'; section: string }
  | { kind: 'server'; serverId: string }

/** 그 터미널 자신의 연결 상태. 서버의 상태와 다를 수 있다 */
export type TerminalState = 'opening' | 'open' | 'exited' | 'lost' | 'failed'

export type ServerTab =
  | { id: string; kind: 'overview' } // 항상 맨 앞, 닫을 수 없음
  /** tmux: 서버에 셸이 남는 탭. leftover: 서버에 남아 있던 것을 여는 탭의 번호 */
  | { id: string; kind: 'terminal'; title: string; state: TerminalState; tmux?: boolean; leftover?: string }
  | { id: string; kind: 'monitoring' }
  | { id: string; kind: 'containers' }
  | { id: string; kind: 'edit' }
  | { id: string; kind: 'file'; path: string; dirty: boolean }

export interface ServerTabs {
  serverId: string
  tabs: ServerTab[]
  activeId: string
}

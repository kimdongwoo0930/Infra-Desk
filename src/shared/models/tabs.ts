// 화면에만 있는 상태. 왼쪽 목록과 가운데 탭 줄이 같은 ServerTabs를 읽는다
export type View =
  | { kind: 'home' }
  | { kind: 'add-server' }
  | { kind: 'settings'; section: string }
  | { kind: 'server'; serverId: string }

/** 그 터미널 자신의 연결 상태. 서버의 상태와 다를 수 있다 */
export type TerminalState = 'opening' | 'open' | 'exited' | 'lost' | 'failed'

export interface RestoredTab {
  after: 'restart' | 'reopen'
  waiting: boolean
}

export type ServerTab =
  | { id: string; kind: 'overview' } // 항상 맨 앞, 닫을 수 없음
  /**
   * tmux: 서버에 셸이 남는 탭. leftover: 서버에 남아 있던 것을 여는 탭의 번호.
   * box: 컨테이너 셸. 되살리지 않는다.
   * restored: 되살린 탭. waiting이면 [다시 연결]을 누르기 전. retry: [다시 연결]·[다시 열기]를 누른 횟수
   */
  | { id: string; kind: 'terminal'; title: string; state: TerminalState; tmux?: boolean; leftover?: string; tail?: { path: string; admin: boolean }; restored?: RestoredTab; retry?: number; box?: { id: string; name: string } }
  | { id: string; kind: 'monitoring' }
  | { id: string; kind: 'containers' }
  | { id: string; kind: 'edit' }
  | { id: string; kind: 'file'; path: string; dirty: boolean }

export interface ServerTabs {
  serverId: string
  tabs: ServerTab[]
  activeId: string
}

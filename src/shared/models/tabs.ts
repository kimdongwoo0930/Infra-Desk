// 화면에만 있는 상태. 왼쪽 목록과 가운데 탭 줄이 같은 ServerTabs를 읽는다
export type View =
  | { kind: 'home' }
  | { kind: 'add-server' }
  | { kind: 'settings'; section: string }
  | { kind: 'server'; serverId: string }

export type ServerTab =
  | { id: string; kind: 'overview' } // 항상 맨 앞, 닫을 수 없음
  | { id: string; kind: 'terminal'; title: string; disconnected: boolean }
  | { id: string; kind: 'monitoring' }
  | { id: string; kind: 'containers' }
  | { id: string; kind: 'edit' }
  | { id: string; kind: 'file'; path: string; dirty: boolean }

export interface ServerTabs {
  serverId: string
  tabs: ServerTab[]
  activeId: string
}

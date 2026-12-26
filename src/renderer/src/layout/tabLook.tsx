// 왼쪽 목록과 탭 줄이 같은 이름과 아이콘을 쓴다
import { Box, File, LayoutGrid, PenLine, Terminal, TrendingUp } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ServerTab, TerminalState } from '../../../shared/models'

const TERMINAL_NOTES: Partial<Record<TerminalState, string>> = { exited: '끝남', lost: '끊김', failed: '열지 못함' }

export function tabLook(tab: ServerTab): { title: string; icon: ReactNode; note?: ReactNode } {
  switch (tab.kind) {
    case 'overview':
      return { title: '개요', icon: <LayoutGrid /> }
    case 'terminal':
      return { title: tab.title, icon: <Terminal />, note: TERMINAL_NOTES[tab.state] }
    case 'monitoring':
      return { title: '모니터링', icon: <TrendingUp /> }
    case 'containers':
      return { title: '컨테이너', icon: <Box /> }
    case 'edit':
      return { title: '편집', icon: <PenLine /> }
    case 'file':
      return {
        title: tab.path.split('/').at(-1) ?? tab.path,
        icon: <File />,
        note: tab.dirty ? <span aria-label="저장 안 됨">●</span> : undefined
      }
  }
}

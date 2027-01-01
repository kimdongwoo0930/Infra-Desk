// 왼쪽 목록과 탭 줄이 같은 이름과 아이콘을 쓴다
import { Box, File, LayoutGrid, PenLine, Terminal, TrendingUp } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ServerTab, TerminalState } from '../../../shared/models'
import { revealed } from '../../../shared/rules/text'
import { tabNames } from '../features/editor/describe'

const TERMINAL_NOTES: Partial<Record<TerminalState, string>> = { exited: '끝남', lost: '끊김', failed: '열지 못함' }

/** 파일 탭 이름. 같은 이름이 둘이면 폴더가 붙는다 */
export function fileNames(tabs: readonly ServerTab[]): Map<string, string> {
  return tabNames(tabs.flatMap((tab) => (tab.kind === 'file' ? [tab.path] : [])))
}

export function tabLook(tab: ServerTab, names?: Map<string, string>): { tip?: string; title: string; icon: ReactNode; note?: ReactNode } {
  switch (tab.kind) {
    case 'overview':
      return { title: '개요', icon: <LayoutGrid /> }
    case 'terminal':
      return { title: tab.title, icon: tab.box ? <Box /> : <Terminal />, note: TERMINAL_NOTES[tab.state] }
    case 'monitoring':
      return { title: '모니터링', icon: <TrendingUp /> }
    case 'containers':
      return { title: '컨테이너', icon: <Box /> }
    case 'edit':
      return { title: '편집', icon: <PenLine /> }
    case 'file':
      return {
        title: revealed(names?.get(tab.path) ?? tab.path.slice(tab.path.lastIndexOf('/') + 1)),
        tip: revealed(tab.path),
        icon: <File />,
        note: tab.dirty ? <span aria-label="저장 안 됨">●</span> : undefined
      }
  }
}

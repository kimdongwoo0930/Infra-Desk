// 창의 맨 윗줄. 창을 끄는 곳이고 창 버튼 자리를 비운다
import type { ReactNode } from 'react'
import { cx } from '../components/ui/cx'

/** 왼쪽 여백. 맥은 왼쪽 위의 신호등 자리. 전체 화면에서는 신호등이 없다 */
export const titleBarStart = 'pl-24 other-os:pl-4 no-window-controls:pl-4'

/** 맥이 아니면 창 버튼이 오른쪽 위에 있다. 오른쪽에 무엇을 두면 --window-controls만큼 비운다 */
export function TitleBar({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <header className={cx('flex h-header-height flex-none items-center gap-2 border-b border-line bg-surface [-webkit-app-region:drag]', className)}>
      {children}
    </header>
  )
}

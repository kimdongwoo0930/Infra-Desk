// 5단계에서 채운다. 설정은 탭이 아니라 왼쪽 목록 자리까지 바꾸는 화면이다
import { ChevronLeft } from 'lucide-react'
import { closeSettings } from '../../stores/ui'

export function SettingsSidebar({ width }: { width: number }) {
  return (
    <nav aria-label="설정" style={{ width }} className="flex-none border-r border-line bg-surface p-3">
      <button
        type="button"
        autoFocus
        onClick={closeSettings}
        className="flex h-control-md w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-ink-secondary -outline-offset-2 hover:bg-surface-hover"
      >
        <ChevronLeft className="size-3.5 flex-none" />
        <span className="min-w-0 flex-1 truncate">서버로 돌아가기</span>
        <kbd className="flex-none text-code text-ink-muted">esc</kbd>
      </button>
    </nav>
  )
}

export function SettingsBody() {
  return <div aria-label="설정 내용" />
}

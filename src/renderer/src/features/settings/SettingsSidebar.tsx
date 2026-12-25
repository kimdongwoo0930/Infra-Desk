// 설정의 왼쪽: 돌아가기, 찾기, 분류
import {
  Box,
  ChevronLeft,
  CircleAlert,
  File,
  Info,
  Lock,
  Search,
  Server,
  Settings as Gear,
  Terminal,
  TrendingUp,
  type LucideIcon
} from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { cx } from '../../components/ui/cx'
import { keyText } from '../../lib/osText'
import { closeSettings, showSettings, useUi } from '../../stores/ui'
import { SECTIONS, type SectionId } from './items'

export const SEARCH_ID = 'settings-search'

const ICONS: Record<SectionId, LucideIcon> = {
  general: Gear,
  servers: Server,
  terminal: Terminal,
  files: File,
  monitoring: TrendingUp,
  containers: Box,
  confirm: Info,
  data: Lock,
  about: CircleAlert
}

export function SettingsSidebar({ width }: { width: number }) {
  const section = useUi((s) => s.settingsSection)
  const query = useUi((s) => s.settingsQuery)
  const searching = query.trim() !== ''

  // 위아래 화살표로 옮기면 바로 그 분류를 보여준다
  const move = (event: KeyboardEvent<HTMLUListElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const buttons = [...event.currentTarget.querySelectorAll('button')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + SECTIONS.length) % SECTIONS.length
    buttons[next]?.focus()
    showSettings(SECTIONS[next]!.id)
  }

  return (
    <nav aria-label="설정" style={{ width }} className="flex flex-none flex-col gap-2.5 overflow-y-auto border-r border-line bg-surface p-3">
      <button
        type="button"
        autoFocus
        data-settings-back
        onClick={closeSettings}
        className="flex h-control-sm w-full flex-none cursor-pointer items-center gap-1.5 rounded-sm px-1.5 text-left text-ink-secondary -outline-offset-2 hover:bg-surface-hover"
      >
        <ChevronLeft className="size-3.5 flex-none" />
        <span className="min-w-0 flex-1 truncate">서버로 돌아가기</span>
        <kbd className="flex-none text-caption text-ink-muted">esc</kbd>
      </button>
      <label className="flex h-control-md flex-none items-center gap-2 rounded-md border border-line-control bg-surface-input px-2.5 text-ink-muted focus-within:border-accent focus-within:ring-3 focus-within:ring-accent-soft">
        <Search className="size-3.5 flex-none" />
        <input
          id={SEARCH_ID}
          type="text"
          spellCheck={false}
          aria-label="설정 찾기"
          placeholder="설정 찾기"
          value={query}
          onChange={(event) => useUi.setState({ settingsQuery: event.target.value })}
          className="min-w-0 flex-1 bg-transparent text-body text-ink outline-hidden placeholder:text-ink-muted"
        />
        <kbd className="flex-none text-caption">{keyText('findSetting')}</kbd>
      </label>
      <ul aria-label="설정 분류" className="flex flex-col gap-0.5" onKeyDown={move}>
        {SECTIONS.map(({ id, label }) => {
          const Icon = ICONS[id]
          const current = !searching && section === id
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={current ? 'page' : undefined}
                tabIndex={section === id ? 0 : -1}
                onClick={() => showSettings(id)}
                className={cx(
                  'flex h-control-md w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left -outline-offset-2',
                  current ? 'bg-surface-selected font-semibold text-ink' : 'text-ink-secondary hover:bg-surface-hover'
                )}
              >
                <Icon className={cx('size-3.5 flex-none', current && 'text-accent-ink')} />
                <span className="min-w-0 truncate">{label}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

import { Box, File, LayoutGrid, Plus, Sparkles, Terminal, TrendingUp, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { ServerTab } from '../../../shared/models'
import { cx } from '../components/ui/cx'
import { IconButton } from '../components/ui/IconButton'
import { Menu } from '../components/ui/Menu'
import type { MenuEntry } from '../components/ui/menuEntries'
import { NOT_YET } from '../features/settings/items'
import { keyText } from '../lib/osText'
import { statusOf, terminalOffReason } from '../lib/status'
import { useData } from '../stores/data'
import { closeAddServer, closeTab, openTab, selectServer, tabsOf, useUi } from '../stores/ui'
import { fileNames, tabLook } from './tabLook'
import { Mid } from '../components/ui/Mid'

/** 고른 서버의 탭 묶음 */
export function ServerTabStrip({ serverId }: { serverId: string }) {
  const tabs = useUi((s) => s.tabs)
  const current = tabsOf(tabs, serverId)
  const status = useData((s) => statusOf(s.statuses, serverId))
  const has = (kind: ServerTab['kind']): boolean => current.tabs.some((t) => t.kind === kind)

  const entries: MenuEntry[] = [
    { type: 'item', label: '터미널', icon: <Terminal />, shortcut: keyText('newTerminal'), disabled: terminalOffReason(status) !== undefined, note: terminalOffReason(status), onSelect: () => openTab(serverId, 'terminal') },
    { type: 'item', label: '모니터링', icon: <TrendingUp />, shortcut: has('monitoring') ? '열려 있음' : undefined, onSelect: () => openTab(serverId, 'monitoring') },
    { type: 'item', label: '컨테이너', icon: <Box />, shortcut: has('containers') ? '열려 있음' : undefined, onSelect: () => openTab(serverId, 'containers') },
    { type: 'item', label: '에이전트', icon: <Sparkles />, note: '나중에', disabled: true, onSelect: () => {} },
    { type: 'separator' },
    { type: 'item', label: '파일 열기…', icon: <File />, shortcut: keyText('openFile'), disabled: true, note: NOT_YET, onSelect: () => {} },
    { type: 'item', label: '탭 나눠 보기', icon: <LayoutGrid />, shortcut: keyText('splitTabs'), disabled: true, note: NOT_YET, onSelect: () => {} }
  ]

  const names = fileNames(current.tabs)

  return (
    <Strip
      activeId={`${serverId}:${current.activeId}`}
      tabs={current.tabs.map((tab) => ({
        key: `${serverId}:${tab.id}`,
        ...tabLook(tab, names),
        onSelect: () => selectServer(serverId, tab.id),
        onClose: tab.kind === 'overview' ? undefined : () => closeTab(serverId, tab.id)
      }))}
      after={<Menu trigger={<IconButton size="sm" label="새 탭" icon={<Plus />} />} entries={entries} />}
    />
  )
}

export function AddServerTabStrip() {
  return (
    <Strip
      activeId="add-server"
      tabs={[{ key: 'add-server', title: '서버 추가', icon: <Plus />, onSelect: () => {}, onClose: closeAddServer }]}
    />
  )
}

interface StripTab {
  key: string
  title: string
  mid?: string
  /** 말풍선. 없으면 title */
  tip?: string
  icon: ReactNode
  note?: ReactNode
  onSelect: () => void
  onClose?: () => void
}

function Strip({ tabs, activeId, after }: { tabs: StripTab[]; activeId: string; after?: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  /** 탭 줄 안에 포커스가 있었는지. 탭을 닫아 버튼이 사라져도 이어 가게 한다 */
  const hadFocus = useRef(false)
  const activeTab = (): HTMLElement | null =>
    list.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]') ?? null

  // 고른 탭은 보이는 자리로 온다. 창이 좁아지거나 "끊김"이 붙어 탭이 넓어져도
  useEffect(() => {
    const reveal = (): void => activeTab()?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    const resized = new ResizeObserver(reveal)
    for (const element of [list.current!, ...list.current!.children]) resized.observe(element)
    return () => resized.disconnect()
  }, [activeId, tabs.length])

  useEffect(() => {
    if (hadFocus.current && document.activeElement === document.body) activeTab()?.focus()
  }, [activeId, tabs.length])

  const move = (step: number): void => {
    const index = tabs.findIndex((t) => t.key === activeId)
    tabs[(index + step + tabs.length) % tabs.length]?.onSelect()
    requestAnimationFrame(() => activeTab()?.focus())
  }

  return (
    <div
      className="flex h-tab-height flex-none items-center border-b border-line bg-surface-sunken"
      onFocus={() => (hadFocus.current = true)}
      onBlur={(event) => {
        // 버튼이 사라져서 생긴 blur는 relatedTarget이 없다
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false
      }}
    >
      <div ref={list} role="tablist" className="flex h-full min-w-0 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const active = tab.key === activeId
          return (
            <div
              key={tab.key}
              className={cx(
                'flex h-full flex-none items-center gap-1 border-t-2 border-r border-r-line pr-1.5 pl-1',
                active ? 'border-t-accent bg-bg text-ink' : 'border-t-transparent text-ink-secondary hover:bg-surface-hover'
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={tab.onSelect}
                onKeyDown={(event) => {
                  // 화살표의 기본 동작(40px 스크롤)이 맞춰 놓은 자리를 어긋나게 한다
                  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') event.preventDefault()
                  if (event.key === 'ArrowRight') move(1)
                  if (event.key === 'ArrowLeft') move(-1)
                  if (event.key === 'Delete' || event.key === 'Backspace') tab.onClose?.()
                }}
                className="flex h-control-sm cursor-pointer items-center gap-2 rounded-sm px-2.5 -outline-offset-2"
              >
                <span className="flex flex-none [&_svg]:size-3.5">{tab.icon}</span>
                {tab.mid ? (
                  <Mid title={tab.mid} text={tab.mid} className="max-w-40" />
                ) : (
                  <span title={tab.tip ?? tab.title} className="max-w-40 overflow-hidden text-ellipsis whitespace-pre">
                    {tab.title}
                  </span>
                )}
                {tab.note && <span className="flex-none text-small text-ink-muted">{tab.note}</span>}
              </button>
              {tab.onClose && (
                <button
                  type="button"
                  aria-label={`${tab.title} 닫기`}
                  title="닫기"
                  // 누르는 것만으로 포커스를 가져오지 않는다. 보던 터미널에 남아 ⌘W와 같게 된다
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={tab.onClose}
                  className="flex size-6 flex-none cursor-pointer items-center justify-center rounded-sm text-ink-muted -outline-offset-2 hover:bg-surface-hover hover:text-ink"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {after && <div className="flex-none px-1.5">{after}</div>}
    </div>
  )
}

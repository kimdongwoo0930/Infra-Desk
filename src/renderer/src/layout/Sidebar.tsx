import {
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  House,
  PenLine,
  Plus,
  Server as ServerIcon,
  Settings,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import { openEdit } from '../features/edit-server/store'
import { formatAddress } from '../lib/address'
import { useEffect, useRef, useState } from 'react'
import type { Server, ServerGroup } from '../../../shared/models'
import { api, features } from '../api'
import { Button } from '../components/ui/Button'
import { Badge } from '../components/ui/Badge'
import { ContextMenu } from '../components/ui/ContextMenu'
import { cx } from '../components/ui/cx'
import { EmptyState } from '../components/ui/EmptyState'
import { inputClass } from '../components/ui/Field'
import { IconButton } from '../components/ui/IconButton'
import { isComposing } from '../components/ui/ime'
import type { MenuEntry } from '../components/ui/menuEntries'
import { StatusDot } from '../components/ui/StatusDot'
import { CheckMark } from '../features/checks/CheckMark'
import { useReturnFocus } from '../lib/focus'
import { useOnline } from '../lib/online'
import { keyText } from '../lib/osText'
import { shownKind, statusLabel, statusOf, terminalOffReason } from '../lib/status'
import { serversInGroup, useData } from '../stores/data'
import {
  closeTab,
  goHome,
  openAddServer,
  openSettings,
  openTab,
  selectServer,
  toggleGroup,
  useUi
} from '../stores/ui'
import { GroupNameInput } from './GroupNameInput'
import { Mid } from '../components/ui/Mid'
import { fileNames, tabLook } from './tabLook'
import { useServerDrag, type Drag } from './useServerDrag'

/** 그 자리에서 이름을 입력하는 중 */
type Editing =
  | { kind: 'rename'; groupId: string }
  /** serverId를 주면 만든 그룹으로 옮긴다 */
  | { kind: 'create'; serverId?: string; from?: string }

export interface SidebarProps {
  width: number
  onCopied: (text: string) => void
  onGroupRemoved: (message: string) => void
}

export function Sidebar({ width, onCopied, onGroupRemoved }: SidebarProps) {
  const loaded = useData((s) => s.loaded)
  const servers = useData((s) => s.servers)
  const groups = useData((s) => s.groups)
  const view = useUi((s) => s.view)
  const collapsed = useUi((s) => s.collapsed)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const nav = useReturnFocus<HTMLElement>()
  /** 옮긴 서버 행이 새 자리에 그려지면 포커스를 준다 */
  const [focusRow, setFocusRow] = useState<{ serverId: string; groupId: string } | null>(null)
  const createdGroup = useRef<string | null>(null)

  useEffect(() => {
    if (!focusRow || editing) return
    if (servers.find((s) => s.id === focusRow.serverId)?.groupId !== focusRow.groupId) return
    list.current?.querySelector<HTMLElement>(`[data-drop-server="${focusRow.serverId}"]`)?.focus()
    setFocusRow(null)
  }, [focusRow, servers, editing])

  const needle = query.trim().toLowerCase()
  const matches = (s: Server): boolean =>
    !needle || s.name.toLowerCase().includes(needle) || s.host.toLowerCase().includes(needle)
  const found = servers.some(matches)
  const { drag, start, wasDragged } = useServerDrag(!needle)
  const noServers = loaded && servers.length === 0
  // 기본 그룹뿐이면 안내만 보여준다
  const hideGroups = noServers && groups.length <= 1 && !editing

  const focusGroup = (id: string): void => {
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-drop-group="${id}"]`)?.focus())
  }

  const groupMenu = (group: ServerGroup): MenuEntry[] => [
    { type: 'item', label: '이 그룹에 서버 추가', icon: <Plus />, onSelect: () => openAddServer(group.id) },
    { type: 'item', label: '이름 바꾸기', icon: <PenLine />, onSelect: () => setEditing({ kind: 'rename', groupId: group.id }) },
    { type: 'item', label: '새 그룹', icon: <Folder />, onSelect: () => setEditing({ kind: 'create', from: group.id }) },
    { type: 'separator' },
    {
      type: 'item',
      label: '모두 접기',
      icon: <ChevronDown />,
      onSelect: () => useUi.setState({ collapsed: Object.fromEntries(groups.map((g) => [g.id, true])) })
    },
    { type: 'separator' },
    {
      type: 'item',
      label: '그룹 삭제',
      icon: <Trash2 />,
      danger: true,
      disabled: group.isDefault,
      onSelect: () => void removeGroup(group)
    }
  ]

  const removeGroup = async (group: ServerGroup): Promise<void> => {
    const count = serversInGroup(servers, group.id).length
    const fallback = groups.find((g) => g.isDefault)
    const result = await api.groups.remove(group.id)
    if (!result.ok || !fallback) return
    const moved = count > 0 ? ` 서버 ${count}대는 ${fallback.name} 그룹으로 옮겼어요.` : ''
    onGroupRemoved(`${group.name} 그룹을 지웠어요.${moved}`)
    focusGroup(fallback.id)
  }

  const nameInput = (label: string, initial: string, groupId: string | null, submit: (name: string) => Promise<string | null>) => (
    <GroupNameInput
      label={label}
      initial={initial}
      onSubmit={submit}
      onClose={(restore) => {
        setEditing(null)
        const serverId = editing?.kind === 'create' ? editing.serverId : undefined
        const created = createdGroup.current
        createdGroup.current = null
        if (!restore) return
        const server = servers.find((s) => s.id === serverId)
        if (server) setFocusRow({ serverId: server.id, groupId: created ?? server.groupId })
        else focusGroup(groupId ?? groups[0]?.id ?? '')
      }}
    />
  )

  return (
    <nav ref={nav} aria-label="서버 목록" style={{ width }} className="flex flex-none flex-col border-r border-line bg-surface">
      <div className="px-3 pt-3 pb-2">
        <input
          type="text"
          aria-label="서버 검색"
          placeholder="서버 검색"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !isComposing(event.nativeEvent)) setQuery('')
          }}
          className={cx(inputClass, 'w-full text-body')}
        />
      </div>

      <div ref={list} data-drop-list className={cx('min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-1', drag && 'cursor-grabbing')}>
        <button
          type="button"
          data-home
          onClick={goHome}
          aria-current={view.kind === 'home' ? 'page' : undefined}
          className="mb-1 flex h-control-sm w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left -outline-offset-2 hover:bg-surface-hover aria-[current]:bg-surface-selected aria-[current]:font-semibold"
        >
          <House className="size-3.5 text-ink-secondary" />
          홈
        </button>

        {noServers && <EmptyState icon={<ServerIcon />} title="아직 서버가 없어요" />}
        {needle && !found && <p className="px-2.5 py-2 text-small text-ink-muted">찾는 서버가 없어요</p>}

        {!hideGroups &&
          groups.map((group) => {
            const members = serversInGroup(servers, group.id)
            const shown = members.filter(matches)
            if (needle && shown.length === 0) return null
            const open = Boolean(needle) || !collapsed[group.id]
            const others = members.filter((s) => s.id !== drag?.serverId)
            const target = drag?.target?.groupId === group.id ? drag.target : null
            return (
              <div key={group.id} data-drop-section={group.id}>
                {editing?.kind === 'rename' && editing.groupId === group.id ? (
                  nameInput('그룹 이름', group.name, group.id, async (name) => {
                    const result = await api.groups.rename(group.id, name)
                    return result.ok ? null : result.message
                  })
                ) : (
                  <ContextMenu entries={groupMenu(group)}>
                    <button
                      type="button"
                      data-drop-group={group.id}
                      aria-expanded={open}
                      onClick={() => toggleGroup(group.id)}
                      title={group.name}
                      className={cx(
                        'mt-1 flex h-control-sm w-full cursor-pointer items-center gap-1.5 rounded-sm px-2 text-left text-caption text-ink-muted -outline-offset-2 hover:bg-surface-hover',
                        target && !open && 'bg-accent-soft'
                      )}
                    >
                      {open ? <ChevronDown className="size-3 flex-none" /> : <ChevronRight className="size-3 flex-none" />}
                      <span className="min-w-0 flex-1 truncate">{group.name}</span>
                      <span>{members.length}</span>
                    </button>
                  </ContextMenu>
                )}
                {open &&
                  shown.map((server) => (
                    <div key={server.id}>
                      {target && others[target.index]?.id === server.id && <DropLine />}
                      <ServerRow
                        server={server}
                        drag={drag}
                        onPointerDown={(event) => start(event, server.id)}
                        // 키보드로 누른 click(detail 0)은 끌기와 상관없다
                        onSelect={(event) => !(event.detail > 0 && wasDragged()) && selectServer(server.id)}
                        onMoved={(groupId) => setFocusRow({ serverId: server.id, groupId })}
                        onNewGroup={() => setEditing({ kind: 'create', serverId: server.id })}
                        onCopied={onCopied}
                      />
                    </div>
                  ))}
                {open && target && target.index >= others.length && <DropLine />}
              </div>
            )
          })}

        {editing?.kind === 'create' &&
          nameInput('새 그룹 이름', '', editing.from ?? null, async (name) => {
            const result = await api.groups.create(name)
            if (!result.ok) return result.message
            createdGroup.current = result.value.id
            if (editing.serverId) await api.servers.move(editing.serverId, result.value.id, 0)
            return null
          })}
      </div>

      <div className="flex gap-2 border-t border-line p-3">
        {/* Button은 늘어나지 않아서 감싼 칸이 폭을 정한다 */}
        <div className="grid min-w-0 flex-1">
          <Button icon={<Plus />} onClick={() => openAddServer()}>
            서버 추가
          </Button>
        </div>
        <IconButton variant="secondary" label="설정" icon={<Settings />} onClick={openSettings} />
      </div>
    </nav>
  )
}

const DropLine = () => <div data-drop-line aria-hidden="true" className="pointer-events-none mx-2 h-0.5 rounded-full bg-accent" />

function ServerRow({
  server,
  drag,
  onPointerDown,
  onSelect,
  onMoved,
  onNewGroup,
  onCopied
}: {
  server: Server
  drag: Drag | null
  onPointerDown: (event: React.PointerEvent) => void
  onSelect: (event: React.MouseEvent) => void
  onMoved: (groupId: string) => void
  onNewGroup: () => void
  onCopied: (text: string) => void
}) {
  const status = useData((s) => statusOf(s.statuses, server.id))
  const cpu = useData((s) => s.summaries[server.id]?.cpuPercent)
  const checks = useData((s) => s.summaries[server.id]?.checks)
  // 점과 글만. 메뉴와 이름 색은 쥔 연결을 따른다
  const shown = shownKind(status, useOnline())
  const label = useData((s) => statusLabel(shown, s.statuses[server.id]))
  const groups = useData((s) => s.groups)
  const view = useUi((s) => s.view)
  const serverTabs = useUi((s) => s.tabs[server.id])
  const selected = view.kind === 'server' && view.serverId === server.id
  const fresh = useUi((s) => server.id in s.fresh)
  const open = serverTabs?.tabs.filter((t) => t.kind !== 'overview') ?? []
  const names = fileNames(open)
  const row = useRef<HTMLButtonElement>(null)
  const tabList = useRef<HTMLUListElement>(null)
  const activeId = selected ? serverTabs?.activeId : undefined

  // 지금 탭 줄(개요면 서버 행)이 보이게 한다. 고른 탭이 바뀔 때만이라 상태를 다시 읽어도 튀지 않는다
  useEffect(() => {
    if (!selected) return
    const current = tabList.current?.querySelector('[data-current]') ?? row.current
    current?.scrollIntoView({ block: 'nearest' })
  }, [selected, activeId, open.length])

  const moveTo = async (groupId: string): Promise<void> => {
    if (groupId === server.groupId) return
    await api.servers.move(server.id, groupId, serversInGroup(useData.getState().servers, groupId).length)
    useUi.setState((s) => ({ collapsed: { ...s.collapsed, [groupId]: false } }))
    onMoved(groupId)
  }

  const entries: MenuEntry[] = [
    {
      type: 'item',
      label: '터미널 열기',
      icon: <Terminal />,
      shortcut: keyText('newTerminal'),
      disabled: terminalOffReason(status) !== undefined,
      note: terminalOffReason(status),
      onSelect: () => openTab(server.id, 'terminal')
    },
    { type: 'separator' },
    { type: 'item', label: '편집', icon: <PenLine />, shortcut: keyText('editServer'), onSelect: () => openEdit(server.id) },
    {
      type: 'sub',
      label: '그룹 옮기기',
      icon: <Folder />,
      entries: [
        ...groups.map((g): MenuEntry => ({
          type: 'item',
          label: g.name,
          checked: g.id === server.groupId,
          onSelect: () => void moveTo(g.id)
        })),
        { type: 'separator' },
        { type: 'item', label: '새 그룹으로…', icon: <Plus />, onSelect: onNewGroup }
      ]
    },
    {
      type: 'item',
      label: '주소 복사',
      icon: <Copy />,
      onSelect: () => {
        const address = formatAddress(server.host, server.port)
        window.api.copyText(address)
        onCopied(address)
      }
    },
    { type: 'separator' },
    {
      type: 'item',
      label: '목록에서 삭제',
      icon: <Trash2 />,
      danger: true,
      onSelect: () => useUi.setState({ removing: server.id })
    }
  ]

  return (
    <>
      <ContextMenu entries={entries}>
        <button
          ref={row}
          type="button"
          data-drop-server={server.id}
          data-drop-group-id={server.groupId}
          onPointerDown={onPointerDown}
          onClick={onSelect}
          aria-current={selected ? 'true' : undefined}
          className={cx(
            'flex h-control-sm w-full cursor-pointer items-center gap-2.5 rounded-md pr-2 pl-3.5 text-left -outline-offset-2 select-none hover:bg-surface-hover aria-[current]:bg-surface-selected aria-[current]:font-semibold',
            drag?.serverId === server.id && 'opacity-45'
          )}
        >
          <StatusDot status={shown} label={label} decorative />
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span title={server.name} className={cx('min-w-0 truncate', status !== 'connected' && !selected && 'text-ink-secondary')}>
              {server.name}
            </span>
            {fresh && (status === 'connected' || status === 'checking' || status === 'input-needed' || status === 'unknown') && (
              <Badge tone="accent">새로 추가</Badge>
            )}
          </span>
          <CheckMark checks={checks} />
          <span className={cx('flex-none text-small font-normal', selected ? 'text-ink' : 'text-ink-muted')}>
            {shown === 'unknown' ? '' : shown === 'connected' && features.metrics ? (cpu === undefined ? '—' : `${cpu}%`) : label}
          </span>
        </button>
      </ContextMenu>

      {open.length > 0 && (
        <ul
          ref={tabList}
          data-drop-after={server.id}
          data-drop-group-id={server.groupId}
          className="mt-0.5 mb-1 ml-4.5 space-y-0.5 border-l border-line-pop pl-2">
          {open.map((tab) => {
            const look = tabLook(tab, names)
            const current = selected && serverTabs?.activeId === tab.id
            return (
              <li
                key={tab.id}
                data-current={current || undefined}
                className={cx(
                  'group flex h-control-sm items-center rounded-sm pr-0.5',
                  current ? 'bg-accent-soft font-semibold text-ink' : 'text-ink-secondary hover:bg-surface-hover'
                )}
              >
                <button
                  type="button"
                  aria-current={current ? 'page' : undefined}
                  onClick={() => selectServer(server.id, tab.id)}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-2 text-left -outline-offset-2"
                >
                  <span className={cx('flex flex-none [&_svg]:size-3.5', current && 'text-accent')}>{look.icon}</span>
                  {look.mid ? (
                    <Mid title={look.mid} text={look.mid} className="flex-1" />
                  ) : (
                    <span title={look.tip ?? look.title} className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre">
                      {look.title}
                    </span>
                  )}
                  {look.note && <span className="flex-none text-small font-normal text-ink-muted">{look.note}</span>}
                </button>
                <button
                  type="button"
                  aria-label={`${server.name} ${look.title} 닫기`}
                  title="닫기"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    closeTab(server.id, tab.id)
                    if (event.detail === 0) row.current?.focus()
                  }}
                  className="flex size-6 flex-none cursor-pointer items-center justify-center rounded-sm text-ink-muted opacity-0 -outline-offset-2 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
                >
                  <X className="size-3" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

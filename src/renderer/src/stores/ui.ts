// 화면에만 있는 상태. 왼쪽 목록과 가운데 탭 줄이 같은 tabs를 읽는다
import { create } from 'zustand'
import type { HistoryRange, LeftoverNotice, RestoredScreen, ScreenLayout, ServerTab, ServerTabs, TerminalState, View } from '../../../shared/models'
import { fileTabsMax } from '../../../shared/config/limits'
import { fileTabId, fileTabPath } from '../../../shared/rules/fileTab'
import { screenTabKind, type ScreenTabKind } from '../../../shared/rules/screenTab'
import { revealed } from '../../../shared/rules/text'
import type { ProgramSort } from '../lib/programOrder'
import { api, features, terminalSupport } from '../api'
import { confirmCloseFile } from '../features/editor/save'
import { docKey, dropDoc, holdDocs, useDocs } from '../features/editor/store'
import { closeChannel } from '../features/terminal/channels'
import { rememberFocus } from '../lib/focus'
import { statusOf, terminalOffReason } from '../lib/status'
import { useData } from './data'
import { restoreTrees, treeLayouts, useFiles } from './files'

export type AddMethod = 'manual' | 'ssh' | 'tailscale'

/** 서버 추가 탭의 입력은 그 화면이 갖고 있어서, 열고 닫을 때 알려준다 */
export const addServerHooks = {
  open: (_groupId: string | null, _method?: AddMethod): void => {},
  close: (): void => {}
}

export type NewTabKind = 'terminal' | 'monitoring' | 'containers' | 'edit'

interface UiState {
  view: View
  /** 서버 추가·설정을 닫으면 돌아갈 곳 */
  beforeAdd: View
  beforeSettings: View
  /** 방금 추가한 서버. 열어 본 뒤 다른 곳으로 가면 표시가 없어진다 */
  fresh: Record<string, 'new' | 'seen'>
  /** 앱이 켜진 동안 마지막에 보던 설정 분류 */
  settingsSection: string
  settingsQuery: string
  tabs: Record<string, ServerTabs>
  collapsed: Record<string, boolean>
  /** 목록에서 삭제를 확인하는 서버 */
  removing: string | null
  /** 닫아도 되는지 묻는 터미널 탭 */
  closing: { serverId: string; tabId: string } | null
  /** 끝내도 되는지 묻는 남은 터미널 */
  ending: LeftoverNotice | null
  /** tmux 설치 띠에서 [다음에]를 누른 서버. 앱을 끌 때까지 */
  tmuxLater: Record<string, true>
  /** 단축키로 글자 크기를 바꾼 횟수. 늘면 터미널이 크기를 잠깐 알린다 */
  fontNotice: number
  /** 모니터링 탭에서 고른 기간. 서버마다가 아니라 앱에 하나 */
  monitoringRange: HistoryRange
  /** 많이 쓰는 프로그램의 차례. 개요의 CPU·메모리 줄에서 열면 그 차례다. 적어 두지 않는다 */
  programSort: ProgramSort
  /** 창이 좁을 때는 저장된 설정 대신 이 값으로 파일 패널을 연다 */
  narrow: boolean
  narrowRight: boolean
  /** 지난 화면을 되살려 봤다. 그 전에는 그리지도 적지도 않는다 */
  restored: boolean
}

export const useUi = create<UiState>()(() => ({
  view: { kind: 'home' },
  beforeAdd: { kind: 'home' },
  beforeSettings: { kind: 'home' },
  fresh: {},
  settingsSection: 'general',
  settingsQuery: '',
  tabs: {},
  collapsed: {},
  removing: null,
  closing: null,
  ending: null,
  tmuxLater: {},
  fontNotice: 0,
  monitoringRange: '1h',
  programSort: 'cpu',
  narrow: false,
  narrowRight: false,
  restored: false
}))

const freshTabs = (serverId: string): ServerTabs => ({
  serverId,
  tabs: [{ id: 'overview', kind: 'overview' }],
  activeId: 'overview'
})

export const tabsOf = (tabs: Record<string, ServerTabs>, serverId: string): ServerTabs =>
  tabs[serverId] ?? freshTabs(serverId)

function setTabs(serverId: string, change: (current: ServerTabs) => ServerTabs): void {
  useUi.setState((s) => ({ tabs: { ...s.tabs, [serverId]: change(tabsOf(s.tabs, serverId)) } }))
}

export const goHome = (): void => useUi.setState({ view: { kind: 'home' } })

/** 모니터링 탭을 연다. about이 메모리나 CPU면 많이 쓰는 프로그램을 그 차례로 */
export function openMonitoring(serverId: string, about?: string): void {
  if (about === 'cpu' || about === 'memory') useUi.setState({ programSort: about })
  openTab(serverId, 'monitoring')
}

/** 마지막에 보던 탭이 열린다. tabId를 주면 그 탭으로 */
export function selectServer(serverId: string, tabId?: string): void {
  setTabs(serverId, (t) => (tabId ? { ...t, activeId: tabId } : t))
  useUi.setState({ view: { kind: 'server', serverId } })
}

export const canOpenTerminal = (serverId: string): boolean =>
  terminalOffReason(statusOf(useData.getState().statuses, serverId)) === undefined

/** 지금 있는 터미널 탭이 쓰지 않는 가장 작은 번호. 끊긴 탭, 끝난 탭, 아직 연결하지 않은 탭도 쓰는 중이다 */
function freeTabNo(tabs: ServerTabs['tabs']): number {
  const used = new Set(tabs.map((tab) => tab.id))
  let no = 1
  while (used.has(`terminal-${no}`)) no++
  return no
}

/** leftover: 서버에 남아 있던 터미널을 여는 번호 */
/** tail: 셸이 열리면 그 파일의 tail -f를 넣는다 */
export function openTab(serverId: string, kind: NewTabKind, leftover?: string, tail?: { path: string; admin: boolean }): void {
  const state = useUi.getState()
  const current = tabsOf(state.tabs, serverId)
  let tab: ServerTab
  if (kind === 'terminal') {
    if (!canOpenTerminal(serverId)) return
    const no = freeTabNo(current.tabs)
    tab = { id: `terminal-${no}`, kind, title: `터미널 ${no}`, state: 'opening', ...(leftover && { leftover, tmux: true }), ...(tail && { tail }) }
  } else {
    // 모니터링·컨테이너·편집은 서버마다 하나
    if (current.tabs.some((t) => t.kind === kind)) return selectServer(serverId, kind)
    tab = { id: kind, kind }
  }
  setTabs(serverId, (t) => ({ ...t, tabs: [...t.tabs, tab], activeId: tab.id }))
  useUi.setState({ view: { kind: 'server', serverId } })
}

/** 컨테이너 셸 탭. 같은 컨테이너를 또 열면 새 탭에 번호가 붙는다 */
export function openShellTab(serverId: string, box: { id: string; name: string }): void {
  if (!canOpenTerminal(serverId)) return
  const current = tabsOf(useUi.getState().tabs, serverId)
  const used = new Set(current.tabs.flatMap((t) => (t.kind === 'terminal' ? [t.title] : [])))
  const base = `${revealed(box.name)} 셸`
  let title = base
  for (let n = 2; used.has(title); n++) title = `${base} ${n}`
  const id = `terminal-${freeTabNo(current.tabs)}`
  setTabs(serverId, (t) => ({ ...t, tabs: [...t.tabs, { id, kind: 'terminal', title, state: 'opening', box }], activeId: id }))
  useUi.setState({ view: { kind: 'server', serverId } })
}

/** 서버마다 파일 하나에 탭 하나. 더 열 수 없으면 false */
export function openFile(serverId: string, path: string): boolean {
  const id = fileTabId(path)
  if (!features.editor || fileTabPath(id) === undefined) return true
  const current = tabsOf(useUi.getState().tabs, serverId)
  if (!current.tabs.some((t) => t.id === id)) {
    if (current.tabs.filter((t) => t.kind === 'file').length >= fileTabsMax) return false
    setTabs(serverId, (t) => ({ ...t, tabs: [...t.tabs, { id, kind: 'file', path, dirty: false }] }))
  }
  selectServer(serverId, id)
  return true
}

/** 파일 이름이 바뀌었다. 탭의 자리와 순서는 둔 채 id와 경로만 바꾼다 */
export function moveFileTabs(serverId: string, map: (path: string) => string): void {
  if (!useUi.getState().tabs[serverId]) return
  setTabs(serverId, (current) => {
    let activeId = current.activeId
    const tabs = current.tabs.map((tab) => {
      if (tab.kind !== 'file' || map(tab.path) === tab.path) return tab
      const path = map(tab.path)
      if (activeId === tab.id) activeId = fileTabId(path)
      return { ...tab, id: fileTabId(path), path }
    })
    return { ...current, tabs, activeId }
  })
}

export function setTerminalState(serverId: string, tabId: string, state: TerminalState, tmux: boolean): void {
  if (!useUi.getState().tabs[serverId]?.tabs.some((t) => t.id === tabId && t.kind === 'terminal' && (t.state !== state || Boolean(t.tmux) !== tmux))) return
  setTabs(serverId, (t) => ({
    ...t,
    tabs: t.tabs.map((tab) => (tab.id === tabId && tab.kind === 'terminal' ? { ...tab, state, tmux } : tab))
  }))
}

/** 셸이 살아 있는 터미널은 묻고 닫는다(설정에서 끌 수 있다). tmux 탭은 끊겨 있어도 서버에 살아 있다 */
export function closeTab(serverId: string, tabId: string): void {
  const tab = tabsOf(useUi.getState().tabs, serverId).tabs.find((t) => t.id === tabId)
  if (tab?.kind === 'file') {
    if (!useDocs.getState().docs[docKey(serverId, tab.path)]?.dirty) return removeTab(serverId, tabId)
    void confirmCloseFile(serverId, tab.path).then((ok) => {
      if (ok) removeTab(serverId, tabId)
    })
    return
  }
  const alive = tab?.kind === 'terminal' && (tab.state === 'open' || (tab.tmux && tab.state !== 'exited'))
  const ask = alive && (useData.getState().settings?.confirm.closeTerminal ?? true)
  if (ask) return useUi.setState({ closing: { serverId, tabId } })
  removeTab(serverId, tabId)
}

/** 터미널 탭의 [다시 연결]·[다시 열기]. 되살린 탭은 여기서부터 보통 탭과 같다 */
export function retryTabs(serverId: string, tabIds: readonly string[]): void {
  setTabs(serverId, (t) => ({
    ...t,
    tabs: t.tabs.map((tab) => {
      if (tab.kind !== 'terminal' || !tabIds.includes(tab.id)) return tab
      if (tab.restored?.waiting) return { ...tab, restored: { ...tab.restored, waiting: false } }
      return { ...tab, retry: (tab.retry ?? 0) + 1 }
    })
  }))
}

export const tabNoOf = (tabId: string): number => Number(tabId.slice('terminal-'.length))

/** 지금 탭을 닫으면 오른쪽 탭, 없으면 왼쪽 탭으로 간다 */
export function removeTab(serverId: string, tabId: string): void {
  closeChannel(serverId, tabId)
  const path = fileTabPath(tabId)
  if (path !== undefined) dropDoc(serverId, path)
  // 채널이 없던 탭(되살린 뒤 연결하지 않은 것)의 세션도 끝낸다
  const box = tabsOf(useUi.getState().tabs, serverId).tabs.some((t) => t.id === tabId && t.kind === 'terminal' && t.box)
  if (tabId.startsWith('terminal-') && !box) terminalSupport?.forget(serverId, tabNoOf(tabId))
  setTabs(serverId, (t) => {
    const index = t.tabs.findIndex((tab) => tab.id === tabId)
    if (index < 0 || t.tabs[index]?.kind === 'overview') return t
    const tabs = t.tabs.filter((tab) => tab.id !== tabId)
    const next = tabs[index] ?? tabs[index - 1]
    return { ...t, tabs, activeId: t.activeId === tabId ? (next?.id ?? 'overview') : t.activeId }
  })
}

/** 저장한 뒤. 편집을 보고 있었으면 개요로. 다른 화면에 있으면 그대로 둔다 */
export function closeEditTab(serverId: string): void {
  setTabs(serverId, (t) => ({
    ...t,
    tabs: t.tabs.filter((tab) => tab.kind !== 'edit'),
    activeId: t.activeId === 'edit' ? 'overview' : t.activeId
  }))
}

/** 열기 전 자리로 포커스를 돌려준다 */
let leaveAddServer = (): void => {}
let leaveSettings = (): void => {}

export function openAddServer(groupId: string | null = null, method?: AddMethod): void {
  const { view, beforeAdd } = useUi.getState()
  const back = view.kind === 'add-server' || view.kind === 'settings' ? beforeAdd : view
  if (view.kind !== 'add-server') leaveAddServer = rememberFocus()
  addServerHooks.open(groupId, method)
  useUi.setState({ view: { kind: 'add-server' }, beforeAdd: back })
}

/** 탭을 닫는다. 적던 값과 끝나지 않은 확인은 버린다 */
export function closeAddServer(): void {
  addServerHooks.close()
  useUi.setState((s) => ({ view: s.beforeAdd }))
  leaveAddServer()
}

export function markFresh(serverId: string): void {
  useUi.setState((s) => ({ fresh: { ...s.fresh, [serverId]: 'new' } }))
}

export function openSettings(): void {
  const { view } = useUi.getState()
  if (view.kind === 'settings') return
  leaveSettings = rememberFocus()
  const section = useUi.getState().settingsSection
  useUi.setState({ view: { kind: 'settings', section }, settingsQuery: '', beforeSettings: view })
}

export function closeSettings(): void {
  useUi.setState((s) => ({ view: s.beforeSettings }))
  leaveSettings()
}

/** 분류를 고르면 찾기는 지운다 */
export function showSettings(section: string): void {
  useUi.setState({ view: { kind: 'settings', section }, settingsSection: section, settingsQuery: '' })
}

export function toggleGroup(id: string): void {
  useUi.setState((s) => ({ collapsed: { ...s.collapsed, [id]: !s.collapsed[id] } }))
}

/** 없어진 서버의 탭과 화면이 남지 않게 한다 */
export function pruneServers(ids: Set<string>): void {
  const keep = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)))
  for (const [id, { tabs }] of Object.entries(useUi.getState().tabs)) {
    if (ids.has(id)) continue
    for (const tab of tabs) {
      closeChannel(id, tab.id)
      if (tab.kind === 'file') dropDoc(id, tab.path)
    }
  }
  const alive = (view: View): View =>
    view.kind === 'server' && !ids.has(view.serverId) ? { kind: 'home' } : view
  useUi.setState((s) => ({
    tabs: keep(s.tabs),
    view: alive(s.view),
    beforeAdd: alive(s.beforeAdd),
    beforeSettings: alive(s.beforeSettings),
    removing: s.removing && ids.has(s.removing) ? s.removing : null,
    closing: s.closing && ids.has(s.closing.serverId) ? s.closing : null,
    ending: s.ending && ids.has(s.ending.serverId) ? s.ending : null
  }))
}

// 서버 목록이 바뀌면 화면 상태를 맞춘다. 서버 상태가 바뀌어도 터미널은 건드리지 않는다(자기 연결로 안다)
useData.subscribe((data, before) => {
  if (data.loaded && data.servers !== before.servers) pruneServers(new Set(data.servers.map((s) => s.id)))
})

/** 그룹마다 저장돼 있는 접힘 */
const savedCollapsed = new Map<string, boolean>()

// 처음 본 그룹은 저장돼 있던 대로 연다
useData.subscribe((data, before) => {
  if (data.groups === before.groups) return
  const added = data.groups.filter((g) => !savedCollapsed.has(g.id))
  if (added.length === 0) return
  for (const group of added) savedCollapsed.set(group.id, group.collapsed)
  useUi.setState((s) => ({
    collapsed: { ...Object.fromEntries(added.map((g) => [g.id, g.collapsed])), ...s.collapsed }
  }))
})

// 접거나 펴면 저장한다
useUi.subscribe(({ collapsed }, before) => {
  if (collapsed === before.collapsed) return
  for (const [id, saved] of savedCollapsed) {
    const next = Boolean(collapsed[id])
    if (next === saved || !useData.getState().groups.some((g) => g.id === id)) continue
    savedCollapsed.set(id, next)
    void api.groups.setCollapsed(id, next)
  }
})

useUi.subscribe(({ view, fresh }, before) => {
  if (view === before.view) return
  const open = view.kind === 'server' ? view.serverId : null
  if (open && fresh[open] === 'new') useUi.setState({ fresh: { ...fresh, [open]: 'seen' } })
  const left = before.view.kind === 'server' ? before.view.serverId : null
  if (left && left !== open && fresh[left] === 'seen') {
    const { [left]: _seen, ...rest } = useUi.getState().fresh
    useUi.setState({ fresh: rest })
  }
})

function applyScreen({ view, servers, terminals, after, suspect, monitoringRange }: RestoredScreen): void {
  if (monitoringRange) useUi.setState({ monitoringRange })
  if (suspect.length > 0) holdDocs(suspect)
  // 트리는 읽기 전의 것이라 벌써 무언가 했어도 받는다
  if (features.files) restoreTrees(Object.fromEntries(Object.entries(servers).flatMap(([id, layout]) => (layout.tree ? [[id, layout.tree]] : []))))
  const now = useUi.getState()
  // 되살리는 사이에 벌써 무언가 했으면 그대로 둔다
  if (now.view.kind !== 'home' || Object.keys(now.tabs).length > 0) return
  const tabs: Record<string, ServerTabs> = {}
  for (const [serverId, layout] of Object.entries(servers)) {
    if (!layout.tabs.length) continue
    // 종류마다 어떻게 되살리는지. 종류를 더하면 여기도 적어야 한다
    const back: Record<ScreenTabKind, (id: string) => ServerTab | undefined> = {
      edit: (id) => ({ id, kind: 'edit' }),
      monitoring: (id) => (features.metrics ? { id, kind: 'monitoring' } : undefined),
      containers: (id) => (features.containers ? { id, kind: 'containers' } : undefined),
      file: (id) => (features.editor ? { id, kind: 'file', path: fileTabPath(id)!, dirty: false } : undefined),
      terminal: (id) => ({ id, kind: 'terminal', title: `터미널 ${tabNoOf(id)}`, state: 'lost', tmux: terminals[serverId]?.[id]?.tmux === true, restored: { after, waiting: true } })
    }
    const restored = layout.tabs.flatMap((id): ServerTab[] => {
      const kind = screenTabKind(id)
      const tab = kind && back[kind](id)
      return tab ? [tab] : []
    })
    const all = [...freshTabs(serverId).tabs, ...restored]
    tabs[serverId] = { serverId, tabs: all, activeId: all.some((tab) => tab.id === layout.active) ? layout.active : 'overview' }
  }
  useUi.setState({ tabs, view: view ? { kind: 'server', serverId: view } : { kind: 'home' } })
}

let restoring: Promise<void> | undefined

/** 켤 때 한 번. 화면을 다시 열었을 때도 */
export function restoreScreen(): Promise<void> {
  return (restoring ??= api.screen
    .restore()
    .then(applyScreen)
    // 되살리지 못해도 앱은 켜진다
    .catch(() => {})
    .then(() => useUi.setState({ restored: true })))
}

/** 설정이나 서버 추가를 보는 중이면 그 뒤에 있는 서버를 적는다 */
function layoutOf({ view, beforeAdd, beforeSettings, tabs, monitoringRange }: UiState): ScreenLayout {
  let shown = view.kind === 'settings' ? beforeSettings : view
  if (shown.kind === 'add-server') shown = beforeAdd
  const trees = treeLayouts(useFiles.getState())
  const ids = new Set([...Object.keys(tabs), ...Object.keys(trees)])
  return {
    view: shown.kind === 'server' ? shown.serverId : null,
    ...(monitoringRange !== '1h' && { monitoringRange }),
    servers: Object.fromEntries(
      [...ids].map((id) => {
        const mine = tabs[id]
        // 컨테이너 셸은 되살리지 않는다
        const written = mine?.tabs.filter((tab) => !(tab.kind === 'terminal' && tab.box)).map((tab) => tab.id).filter((tabId) => screenTabKind(tabId) !== undefined)
        const tree = trees[id]
        return [id, { tabs: written ?? [], active: mine?.activeId ?? 'overview', ...(tree && { tree }) }]
      })
    )
  }
}

let sent = ''
function keepScreen(): void {
  const state = useUi.getState()
  if (!state.restored) return
  const layout = layoutOf(state)
  const text = JSON.stringify(layout)
  if (text === sent) return
  sent = text
  void api.screen.save(layout).catch(() => {})
}
useUi.subscribe(keepScreen)
useFiles.subscribe(keepScreen)

// 탭과 왼쪽 목록의 ●, 트리의 "편집 중"
useDocs.subscribe(({ docs }, before) => {
  if (docs === before.docs) return
  const dirty = (serverId: string, path: string): boolean => Boolean(docs[docKey(serverId, path)]?.dirty)
  for (const { serverId, tabs } of Object.values(useUi.getState().tabs)) {
    if (!tabs.some((t) => t.kind === 'file' && t.dirty !== dirty(serverId, t.path))) continue
    setTabs(serverId, (current) => ({ ...current, tabs: current.tabs.map((t) => (t.kind === 'file' ? { ...t, dirty: dirty(serverId, t.path) } : t)) }))
  }
})

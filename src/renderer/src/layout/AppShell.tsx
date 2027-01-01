import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { Server } from '../../../shared/models'
import type { MenuCommand } from '../../../shared/bridge/menu'
import { api, features, terminalSupport } from '../api'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { EmptyState } from '../components/ui/EmptyState'
import { ToastStack, useToasts } from '../components/ui/Toast'
import { AddServer } from '../features/add-server/AddServer'
import { Containers } from '../features/containers/Containers'
import { EditServer } from '../features/edit-server/EditServer'
import { openEdit } from '../features/edit-server/store'
import { AskDialog } from '../features/editor/AskDialog'
import { DeleteDialog } from '../features/files/DeleteDialog'
import { SameNameDialog } from '../features/sameName/SameNameDialog'
import { watchTransfers } from '../features/transfer/store'
import { SudoDialog } from '../features/sudo/SudoDialog'
import { FileTab } from '../features/editor/FileTab'
import { Monitoring } from '../features/monitoring/Monitoring'
import { QuitBand } from '../features/quit/QuitBand'
import { watchQuitWait } from '../features/quit/store'
import { watchQuit } from '../features/quit/watch'
import { saveDoc } from '../features/editor/save'
import { unsavedCount } from '../features/editor/store'
import { Home } from '../features/home/Home'
import { Overview } from '../features/overview/Overview'
import { changeFontSize, terminalFocused } from '../features/terminal/fontSize'
import { endLeftover, useLeftoverNotices } from '../features/terminal/leftovers'
import { Terminals } from '../features/terminal/Terminals'
import { SettingsBody } from '../features/settings/Settings'
import { SettingsSidebar } from '../features/settings/SettingsSidebar'
import { dialogOpen, recoverFocus } from '../lib/focus'
import { statusOf } from '../lib/status'
import { changeSettings, useData, whenServerGone } from '../stores/data'
import { closeNotices, notify, setNotifier, shortName } from '../stores/notices'
import { active } from '../features/transfer/format'
import { useTransfers } from '../features/transfer/store'
import { closeAddServer, closeTab, goHome, openSettings, openTab, removeTab, tabsOf, useUi } from '../stores/ui'
import { FilePanel } from './FilePanel'
import { Resizer } from './Resizer'
import { Sidebar } from './Sidebar'
import { StatusBar } from './StatusBar'
import { fileNames, tabLook } from './tabLook'
import { AddServerTabStrip, ServerTabStrip } from './TabStrip'
import { ConnectionBand } from './NetworkBand'
import { TopBar } from './TopBar'
import { centerMinPx, narrowWindowPx } from '../config/layout'
import { DEFAULT_SETTINGS, SETTING_RANGES } from '../../../shared/config/settings'

const [leftMinPx, leftMaxPx] = SETTING_RANGES['general.leftWidth']
const [rightMinPx, rightMaxPx] = SETTING_RANGES['general.rightWidth']
const LEFT = { min: leftMinPx, max: leftMaxPx }
const RIGHT = { min: rightMinPx, max: rightMaxPx }

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const update = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return width
}

/** 지금 보는 화면. 달라지면 옮긴 것 */
function screenOf({ view, tabs }: ReturnType<typeof useUi.getState>): string {
  return view.kind === 'server' ? `${view.serverId}:${tabsOf(tabs, view.serverId).activeId}` : view.kind
}

function useHeight(): [number, (element: HTMLElement | null) => void] {
  const [height, setHeight] = useState(0)
  const [element, setElement] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [height, setElement]
}

function toggleLeft(): void {
  if (useUi.getState().view.kind === 'settings') return
  changeSettings((s) => ({ general: { leftPanel: !s.general.leftPanel } }))
}

function toggleRight(): void {
  const { view, narrow } = useUi.getState()
  if (view.kind !== 'server') return
  if (narrow) useUi.setState((s) => ({ narrowRight: !s.narrowRight }))
  else changeSettings((s) => ({ general: { rightPanel: !s.general.rightPanel } }))
}

const ZOOM_STEP = { 'zoom-in': 1, 'zoom-out': -1, 'zoom-reset': 0 } as const

function runCommand(command: MenuCommand): void {
  // 확대는 창이나 메뉴가 떠 있어도 한다
  if (command === 'zoom-in' || command === 'zoom-out' || command === 'zoom-reset') {
    const step = ZOOM_STEP[command]
    return terminalFocused() ? changeFontSize(step) : window.api.zoom(step)
  }
  if (dialogOpen()) return
  // 메뉴가 열려 있으면 닫기만 한다
  if (document.querySelector('[role=menu]')) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    return
  }
  const { view, tabs } = useUi.getState()
  switch (command) {
    case 'settings':
      return openSettings()
    case 'toggle-left':
      return toggleLeft()
    case 'toggle-right':
      return toggleRight()
    case 'new-terminal':
      if (view.kind === 'server') openTab(view.serverId, 'terminal')
      return
    case 'edit-server':
      if (view.kind === 'server') openEdit(view.serverId)
      return
    case 'save':
      saveShown()
      return
    case 'close-tab':
      if (view.kind === 'add-server') closeAddServer()
      if (view.kind === 'server') closeTab(view.serverId, tabsOf(tabs, view.serverId).activeId)
  }
}

/** 지금 보는 탭이 파일이면 저장한다. 파일 탭이 아니면 false */
function saveShown(): boolean {
  const { view, tabs } = useUi.getState()
  if (view.kind !== 'server') return false
  const shown = tabsOf(tabs, view.serverId)
  const tab = shown.tabs.find((t) => t.id === shown.activeId)
  if (tab?.kind !== 'file') return false
  void saveDoc(view.serverId, tab.path)
  return true
}

/**
 * ⌘S는 메뉴보다 화면이 먼저 받는다. 한글을 조합하는 중에도 저장한다(조합 중인 글자는 벌써 글에 있다).
 * 자리(code)로 본다. 한글 자판에서는 key가 ㄴ이다
 */
function onSaveKey(event: KeyboardEvent): void {
  const mod = window.api.os === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (event.code !== 'KeyS' || !mod || event.altKey || event.shiftKey) return
  // 파일 탭이 아니면 그대로 둔다. Ctrl+S는 터미널이 받는다
  if (dialogOpen() || !saveShown()) return
  event.preventDefault()
}

export function AppShell() {
  const settings = useData((s) => s.settings) ?? DEFAULT_SETTINGS
  const servers = useData((s) => s.servers)
  const view = useUi((s) => s.view)
  const tabs = useUi((s) => s.tabs)
  const narrow = useUi((s) => s.narrow)
  const narrowRight = useUi((s) => s.narrowRight)
  const removing = useUi((s) => s.removing)
  const windowWidth = useWindowWidth()
  /** 경계를 끄는 동안의 폭 */
  const [preview, setPreview] = useState<{ left?: number; right?: number }>({})
  const { toasts, push, dismiss, dismissTag, update, clearSuccess } = useToasts()
  useEffect(() => setNotifier(push, dismissTag, update), [push, dismissTag, update])
  useLeftoverNotices(terminalSupport?.leftovers)
  useEffect(() => useUi.subscribe((now, before) => screenOf(now) !== screenOf(before) && clearSuccess()), [clearSuccess])
  const [toastSpace, toastRef] = useHeight()

  // 켤 때 못 읽은 파일이나 저장 실패
  const problems = useData((s) => s.problems)
  useEffect(() => {
    const waiting = useData.getState().problems
    if (waiting.length === 0) return
    useData.setState({ problems: [] })
    for (const problem of waiting) {
      const tag = `problem:${problem.title}:${problem.body}`
      dismissTag(tag)
      push({ tag, tone: 'error', ...problem })
    }
  }, [problems, push, dismissTag])

  const server = view.kind === 'server' ? servers.find((s) => s.id === view.serverId) : undefined
  const inSettings = view.kind === 'settings'
  const leftOpen = settings.general.leftPanel && !inSettings
  const rightOpen = Boolean(server) && (narrow ? narrowRight : settings.general.rightPanel)

  const leftWanted = clamp(preview.left ?? settings.general.leftWidth, LEFT.min, LEFT.max)
  const rightWanted = clamp(preview.right ?? settings.general.rightWidth, RIGHT.min, RIGHT.max)
  // 창이 좁으면 가운데가 남도록 파일 패널, 왼쪽 목록 순서로 줄인다
  const rightMax = clamp(windowWidth - (leftOpen ? leftWanted : 0) - centerMinPx, RIGHT.min, RIGHT.max)
  const rightWidth = clamp(rightWanted, RIGHT.min, rightMax)
  const leftMax = clamp(windowWidth - (rightOpen ? rightWidth : 0) - centerMinPx, LEFT.min, LEFT.max)
  const leftWidth = clamp(leftWanted, LEFT.min, leftMax)

  useEffect(() => {
    useUi.setState({ narrow: windowWidth < narrowWindowPx, ...(windowWidth >= narrowWindowPx && { narrowRight: false }) })
  }, [windowWidth])

  useEffect(() => watchQuit(), [])
  useEffect(() => watchQuitWait(), [])
  useEffect(() => watchTransfers(), [])
  useEffect(() => {
    window.addEventListener('keydown', onSaveKey, true)
    return () => window.removeEventListener('keydown', onSaveKey, true)
  }, [])
  useEffect(() => window.api.onMenuCommand(runCommand), [])

  const copied = useCallback(
    (text: string) => push({ tone: 'success', title: '주소를 복사했어요', body: text }),
    [push]
  )
  const succeeded = useCallback((title: string) => push({ tone: 'success', title }), [push])

  const saveWidth = (side: 'left' | 'right', width: number): void => {
    setPreview((p) => ({ ...p, [side]: width }))
    changeSettings(() => ({ general: side === 'left' ? { leftWidth: width } : { rightWidth: width } }))
  }
  // 화면이 바뀌지 않는 조절은 저장하지 않는다
  const resetWidth = (side: 'left' | 'right'): void => {
    const [shown, limit, max] = side === 'left' ? [leftWidth, LEFT, leftMax] : [rightWidth, RIGHT, rightMax]
    const value = DEFAULT_SETTINGS.general[side === 'left' ? 'leftWidth' : 'rightWidth']
    if (clamp(value, limit.min, max) !== shown) saveWidth(side, value)
  }
  // 저장한 값이 돌아오면 끌던 값은 버린다
  useEffect(() => setPreview({}), [settings.general.leftWidth, settings.general.rightWidth])

  return (
    <div className="flex h-screen flex-col">
      <TopBar
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        leftDisabled={inSettings}
        rightDisabled={!server}
        onToggleLeft={toggleLeft}
        onToggleRight={toggleRight}
      />
      <ConnectionBand />
      <QuitBand />
      <div className="flex min-h-0 flex-1">
        {inSettings && <SettingsSidebar width={leftWidth} />}
        {leftOpen && (
          <>
            <Sidebar width={leftWidth} onCopied={copied} onGroupRemoved={succeeded} />
            <Resizer
              label="서버 목록 폭"
              side="left"
              width={leftWidth}
              min={LEFT.min}
              max={leftMax}
              onPreview={(left) => setPreview((p) => ({ ...p, left }))}
              onCommit={(width) => saveWidth('left', width)}
              onReset={() => resetWidth('left')}
            />
          </>
        )}

        <div className="relative flex min-w-0 flex-1 flex-col">
          {view.kind === 'add-server' && <AddServerTabStrip />}
          {server && <ServerTabStrip serverId={server.id} />}
          <main
            className="relative min-h-0 flex-1 overflow-auto"
            // 알림이 떠 있는 동안은 그만큼 더 내려 볼 수 있어서 버튼이 가려지지 않는다.
            // 컨테이너 탭은 안에서 스크롤해서 높이를 줄이지 않고, 여백을 그 스크롤의 끝에 둔다(--notice-space)
            style={toastSpace > 0 ? (server && tabsOf(tabs, server.id).activeId === 'containers' ? ({ '--notice-space': `${toastSpace + 16}px` } as CSSProperties) : { paddingBottom: toastSpace + 16 }) : undefined}
          >
            {view.kind === 'home' && <Home />}
            {view.kind === 'add-server' && <AddServer />}
            {inSettings && <SettingsBody onDone={succeeded} />}
            {server && tabsOf(tabs, server.id).activeId === 'overview' && <Overview key={server.id} server={server} />}
            {server && tabsOf(tabs, server.id).activeId === 'edit' && <EditServer key={server.id} server={server} />}
            {server && <ActiveFile key={`file:${server.id}`} server={server} />}
            {server && <ActiveMonitoring server={server} />}
            {server && <ActiveContainers server={server} />}
            {terminalSupport && <Terminals support={terminalSupport} />}
          </main>
          {/* 알림창은 가운데 작업 영역 오른쪽 아래. 파일 패널을 가리지 않는다 */}
          <div className="absolute right-4 bottom-4 left-4 z-30 flex justify-end pointer-events-none [&_[aria-live]>*]:pointer-events-auto">
            <div ref={toastRef}>
              <ToastStack toasts={toasts} onDismiss={dismiss} />
            </div>
          </div>
        </div>

        {server && rightOpen && (
          <>
            <Resizer
              label="파일 패널 폭"
              side="right"
              width={rightWidth}
              min={RIGHT.min}
              max={rightMax}
              onPreview={(right) => setPreview((p) => ({ ...p, right }))}
              onCommit={(width) => saveWidth('right', width)}
              onReset={() => resetWidth('right')}
            />
            <FilePanel server={server} width={rightWidth} />
          </>
        )}
      </div>
      <StatusBar />
      <CloseTerminalDialog />
      <EndLeftoverDialog />
      <AskDialog />
      <SudoDialog />
      <DeleteDialog />
      <SameNameDialog />
      <RemoveServerDialog
        serverId={removing}
        onRemoved={(name) => push({ tone: 'success', title: `${shortName(name)} 서버를 목록에서 삭제했어요` })}
      />
    </div>
  )
}

/** 셸이 살아 있는 터미널 탭을 닫기 전 */
function CloseTerminalDialog() {
  const closing = useUi((s) => s.closing)
  const tab = useUi((s) => (closing ? s.tabs[closing.serverId]?.tabs.find((t) => t.id === closing.tabId) : undefined))
  const title = tab?.kind === 'terminal' ? tab.title : ''
  /** 서버에 닿지 않는 끊긴 tmux 탭. 지금은 끝낼 수 없다. 서버에 연결돼 있으면(되살린 탭 등) 바로 끝난다 */
  const reachable = useData((s) => closing !== null && statusOf(s.statuses, closing.serverId) === 'connected')
  const away = tab?.kind === 'terminal' && tab.tmux && (tab.state === 'lost' || tab.state === 'failed') && !reachable
  const cancel = (): void => useUi.setState({ closing: null })
  return (
    <ConfirmDialog
      open={tab !== undefined}
      title={`${objectOfNumber(title)} 닫을까요?`}
      description={away ? '서버에서 돌던 명령도 끝나요. 지금은 끊겨 있어서 다음에 연결할 때 끝내요' : '이 터미널에서 돌던 명령도 끝나요'}
      dontAskLabel="다음부터 묻지 않기"
      cancelLabel="취소"
      confirmLabel="닫기"
      onCancel={cancel}
      onConfirm={(dontAsk) => {
        if (!closing) return
        cancel()
        if (dontAsk) changeSettings(() => ({ confirm: { closeTerminal: false } }))
        removeTab(closing.serverId, closing.tabId)
        recoverFocus()
      }}
    />
  )
}

/** 서버에 남은 터미널을 [끝내기] 전 */
function EndLeftoverDialog() {
  const ending = useUi((s) => s.ending)
  const cancel = (): void => useUi.setState({ ending: null })
  return (
    <ConfirmDialog
      open={ending !== null}
      title="남은 터미널을 끝낼까요?"
      description={`${ending?.programs.join(', ') ?? ''} · 서버에서 돌던 명령도 끝나요`}
      dontAskLabel="다음부터 묻지 않기"
      cancelLabel="취소"
      confirmLabel="끝내기"
      onCancel={cancel}
      onConfirm={(dontAsk) => {
        if (!ending || !terminalSupport) return
        cancel()
        if (dontAsk) changeSettings(() => ({ confirm: { closeTerminal: false } }))
        closeNotices(`leftover:${ending.id}`)
        endLeftover(terminalSupport.leftovers, ending.id)
        recoverFocus()
      }}
    />
  )
}

/** 숫자로 끝나는 이름에 '을/를' */
const objectOfNumber = (name: string): string => `${name}${/[2459]$/.test(name) ? '를' : '을'}`

/** 고른 탭이 파일이면 */
function ActiveFile({ server }: { server: Server }) {
  const path = useUi((s) => {
    const { tabs, activeId } = tabsOf(s.tabs, server.id)
    const tab = tabs.find((t) => t.id === activeId)
    return tab?.kind === 'file' ? tab.path : undefined
  })
  return path === undefined ? null : <FileTab key={path} server={server} path={path} />
}

/** 고른 탭이 모니터링이면 */
function ActiveMonitoring({ server }: { server: Server }) {
  const on = useUi((s) => {
    const { tabs, activeId } = tabsOf(s.tabs, server.id)
    return tabs.find((t) => t.id === activeId)?.kind === 'monitoring'
  })
  if (!on) return null
  if (!features.metrics) return <EmptyState title="아직 할 수 없어요" />
  return <Monitoring key={server.id} server={server} />
}

/** 고른 탭이 컨테이너면 */
function ActiveContainers({ server }: { server: Server }) {
  const on = useUi((s) => {
    const { tabs, activeId } = tabsOf(s.tabs, server.id)
    return tabs.find((t) => t.id === activeId)?.kind === 'containers'
  })
  if (!on) return null
  if (!features.containers) return <EmptyState title="아직 할 수 없어요" />
  return <Containers key={server.id} server={server} />
}

function RemoveServerDialog({ serverId, onRemoved }: { serverId: string | null; onRemoved: (name: string) => void }) {
  const server = useData((s) => s.servers.find((x) => x.id === serverId))
  const keys = useData((s) => s.keys)
  const keepDays = useData((s) => s.settings?.monitoring.keepDays ?? DEFAULT_SETTINGS.monitoring.keepDays)
  const tabs = useUi((s) => (serverId ? s.tabs[serverId] : undefined))
  const open = tabs?.tabs.filter((t) => t.kind !== 'overview') ?? []
  const connected = useData((s) => (serverId ? statusOf(s.statuses, serverId) === 'connected' : false))
  // 붙어 있는 터미널은 끝낸다. 끊긴 tmux 탭은 서버에 닿을 때만 끝낼 수 있다
  const terminals = open.filter((t) => t.kind === 'terminal')
  const ends = terminals.some((t) => t.state === 'opening' || t.state === 'open' || (connected && t.tmux && t.state !== 'exited'))
  const stays = !connected && terminals.some((t) => t.tmux && (t.state === 'lost' || t.state === 'failed'))
  const auth = server?.auth
  const key = auth?.kind === 'key' ? keys.find((k) => k.id === auth.keyId) : undefined
  const close = (): void => useUi.setState({ removing: null })
  const unsaved = serverId ? unsavedCount(serverId) : 0
  const moving = useTransfers((s) => s.rows.filter((row) => row.serverId === serverId && (active(row) || row.finishing)).length)

  const remove = async (): Promise<void> => {
    if (!server) return
    // 지우는 서버를 보고 있었을 때만 홈으로 간다
    const { view } = useUi.getState()
    const viewing = view.kind === 'server' && view.serverId === server.id
    close()
    const result = await api.servers.remove(server.id)
    if (!result.ok) return
    if (viewing) goHome()
    onRemoved(server.name)
    // 확인 창이 이미 남는다고 말했으면 또 알리지 않는다
    if (result.value?.terminalsMayRemain && !stays) notify({ tone: 'warning', title: '서버에 끝나지 않은 터미널이 남아 있을 수 있어요' })
    await whenServerGone(server.id)
    if (viewing) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-home]')?.focus())
    else recoverFocus()
  }

  return (
    <ConfirmDialog
      open={Boolean(server)}
      tone="danger"
      title={`${server?.name ?? ''} 서버를 목록에서 삭제할까요?`}
      description="InfraDesk의 서버 목록에서만 지워요."
      items={[
        ...(moving > 0 ? [`진행 중인 전송 ${moving}개도 멈춰요`] : []),
        ...(unsaved > 0 ? [`저장 안 한 파일 ${unsaved}개의 고친 내용이 사라져요`] : []),
        ...(open.length > 0 ? [`열린 탭 ${open.length}개(${open.map((t) => tabLook(t, fileNames(open)).title).join(', ')})를 닫아요`] : []),
        ...(ends ? ['터미널에서 돌던 명령도 끝나요'] : []),
        ...(stays ? ['끊긴 터미널에서 돌던 명령은 서버에 남아요'] : []),
        ...(features.metrics ? [`이 서버의 모니터링 기록(${keepDays}일)을 지워요`] : []),
        ...(key ? [`${key.name} 키는 키 목록에 남아요. 키 파일도 지우지 않아요`] : []),
        ...(auth?.kind === 'password' && auth.saved ? ['저장된 비밀번호도 지워요'] : []),
        '서버와 서버의 파일은 그대로예요'
      ]}
      bullets
      cancelLabel="취소"
      confirmLabel="목록에서 삭제"
      onCancel={close}
      onConfirm={() => void remove()}
    />
  )
}

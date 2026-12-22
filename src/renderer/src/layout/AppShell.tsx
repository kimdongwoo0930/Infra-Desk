import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_SETTINGS } from '../../../shared/models'
import type { MenuCommand } from '../../../shared/menu'
import { api } from '../api'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { isComposing } from '../components/ui/ime'
import { ToastStack, useToasts } from '../components/ui/Toast'
import { AddServer } from '../features/add-server/AddServer'
import { Home } from '../features/home/Home'
import { Overview } from '../features/overview/Overview'
import { SettingsBody, SettingsSidebar } from '../features/settings/Settings'
import { josa } from '../lib/josa'
import { changeSettings, useData } from '../stores/data'
import { closeAddServer, closeSettings, closeTab, openSettings, openTab, tabsOf, useUi } from '../stores/ui'
import { FilePanel } from './FilePanel'
import { Resizer } from './Resizer'
import { Sidebar } from './Sidebar'
import { StatusBar } from './StatusBar'
import { tabLook } from './tabLook'
import { AddServerTabStrip, ServerTabStrip } from './TabStrip'
import { TopBar } from './TopBar'

/** 이보다 좁으면 파일 패널을 접는다 */
const NARROW_WIDTH = 1200
/** 패널을 넓혀도 가운데에 남기는 폭 */
const CENTER_MIN = 360
const LEFT = { min: 200, max: 360 }
const RIGHT = { min: 240, max: 480 }

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** 확인 창이나 입력 창이 떠 있는지 */
const dialogOpen = (): boolean => document.querySelector('[role=dialog], [role=alertdialog]') !== null

function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const update = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return width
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

function runCommand(command: MenuCommand): void {
  if (dialogOpen()) return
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
    case 'close-tab':
      if (view.kind === 'add-server') closeAddServer()
      if (view.kind === 'server') closeTab(view.serverId, tabsOf(tabs, view.serverId).activeId)
  }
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
  const { toasts, push, dismiss } = useToasts()

  const server = view.kind === 'server' ? servers.find((s) => s.id === view.serverId) : undefined
  const inSettings = view.kind === 'settings'
  const leftOpen = settings.general.leftPanel && !inSettings
  const rightOpen = Boolean(server) && (narrow ? narrowRight : settings.general.rightPanel)

  const leftWanted = clamp(preview.left ?? settings.general.leftWidth, LEFT.min, LEFT.max)
  const rightWanted = clamp(preview.right ?? settings.general.rightWidth, RIGHT.min, RIGHT.max)
  // 창이 좁으면 가운데가 남도록 파일 패널, 왼쪽 목록 순서로 줄인다
  const rightWidth = clamp(rightWanted, RIGHT.min, Math.max(RIGHT.min, windowWidth - (leftOpen ? leftWanted : 0) - CENTER_MIN))
  const leftWidth = clamp(leftWanted, LEFT.min, Math.max(LEFT.min, windowWidth - (rightOpen ? rightWidth : 0) - CENTER_MIN))

  useEffect(() => {
    useUi.setState({ narrow: windowWidth < NARROW_WIDTH, ...(windowWidth >= NARROW_WIDTH && { narrowRight: false }) })
  }, [windowWidth])

  useEffect(() => window.api.onMenuCommand(runCommand), [])

  // 설정은 Esc로 닫는다
  useEffect(() => {
    if (!inSettings) return
    const close = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposing(event) || dialogOpen()) return
      closeSettings()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [inSettings])

  const copied = useCallback(
    (text: string) => push({ tone: 'success', title: '주소를 복사했어요', body: text }),
    [push]
  )
  const groupRemoved = useCallback((title: string) => push({ tone: 'success', title }), [push])

  const saveWidth = (side: 'left' | 'right', width: number): void => {
    setPreview((p) => ({ ...p, [side]: width }))
    changeSettings(() => ({ general: side === 'left' ? { leftWidth: width } : { rightWidth: width } }))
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
      <div className="flex min-h-0 flex-1">
        {inSettings && <SettingsSidebar width={leftWidth} />}
        {leftOpen && (
          <>
            <Sidebar width={leftWidth} onCopied={copied} onGroupRemoved={groupRemoved} />
            <Resizer
              label="서버 목록 폭"
              side="left"
              width={leftWidth}
              {...LEFT}
              onPreview={(left) => setPreview((p) => ({ ...p, left }))}
              onCommit={(width) => saveWidth('left', width)}
              onReset={() => saveWidth('left', DEFAULT_SETTINGS.general.leftWidth)}
            />
          </>
        )}

        <div className="relative flex min-w-0 flex-1 flex-col">
          {view.kind === 'add-server' && <AddServerTabStrip />}
          {server && <ServerTabStrip serverId={server.id} />}
          <main className="relative min-h-0 flex-1 overflow-auto">
            {view.kind === 'home' && <Home />}
            {view.kind === 'add-server' && <AddServer />}
            {inSettings && <SettingsBody />}
            {server && tabsOf(tabs, server.id).activeId === 'overview' && <Overview server={server} />}
          </main>
          {/* 알림창은 가운데 작업 영역 오른쪽 아래. 파일 패널을 가리지 않는다 */}
          <div className="absolute right-4 bottom-4 left-4 z-30 flex justify-end pointer-events-none [&_[aria-live]>*]:pointer-events-auto">
            <ToastStack toasts={toasts} onDismiss={dismiss} />
          </div>
        </div>

        {server && rightOpen && (
          <>
            <Resizer
              label="파일 패널 폭"
              side="right"
              width={rightWidth}
              {...RIGHT}
              onPreview={(right) => setPreview((p) => ({ ...p, right }))}
              onCommit={(width) => saveWidth('right', width)}
              onReset={() => saveWidth('right', DEFAULT_SETTINGS.general.rightWidth)}
            />
            <FilePanel server={server} width={rightWidth} />
          </>
        )}
      </div>
      <StatusBar />
      <RemoveServerDialog
        serverId={removing}
        onRemoved={(name) => push({ tone: 'success', title: `${josa(name, '을', '를')} 목록에서 삭제했어요` })}
      />
    </div>
  )
}

function RemoveServerDialog({ serverId, onRemoved }: { serverId: string | null; onRemoved: (name: string) => void }) {
  const server = useData((s) => s.servers.find((x) => x.id === serverId))
  const keys = useData((s) => s.keys)
  const keepDays = useData((s) => s.settings?.monitoring.keepDays ?? DEFAULT_SETTINGS.monitoring.keepDays)
  const tabs = useUi((s) => (serverId ? s.tabs[serverId] : undefined))
  const open = tabs?.tabs.filter((t) => t.kind !== 'overview') ?? []
  const auth = server?.auth
  const key = auth?.kind === 'key' ? keys.find((k) => k.id === auth.keyId) : undefined
  const close = (): void => useUi.setState({ removing: null })

  const remove = async (): Promise<void> => {
    if (!server) return
    close()
    const result = await api.servers.remove(server.id)
    if (!result.ok) return
    useUi.setState({ view: { kind: 'home' } })
    onRemoved(server.name)
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-home]')?.focus())
  }

  return (
    <ConfirmDialog
      open={Boolean(server)}
      tone="danger"
      title={`${josa(server?.name ?? '', '을', '를')} 목록에서 삭제할까요?`}
      description="InfraDesk의 서버 목록에서만 지워요."
      items={[
        ...(open.length > 0 ? [`열린 탭 ${open.length}개(${open.map((t) => tabLook(t).title).join(', ')})를 닫아요`] : []),
        `이 서버의 모니터링 기록(${keepDays}일)을 지워요`,
        ...(key ? [`키 ${josa(key.name, '은', '는')} 키 목록에 남아요. 키 파일도 지우지 않아요`] : []),
        '서버와 서버의 파일은 그대로예요'
      ]}
      cancelLabel="취소"
      confirmLabel="목록에서 삭제"
      onCancel={close}
      onConfirm={() => void remove()}
    />
  )
}

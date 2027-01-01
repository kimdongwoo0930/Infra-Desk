// 껐다 켜면 돌아오는 화면: 화면이 적은 모양(layoutOf) → 저장 → main의 restore → 화면이 되살림(applyScreen)까지 이어서
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { createScreenHandlers, type ScreenHandlers } from '../../src/main/ipc/screenHandlers'
import { createData } from '../../src/main/store/dataService'
import { testCipher } from '../../src/main/store/testCipher'
import { makeHome } from '../helpers/ssh-practice'
import { tempDir } from '../helpers/temp'

const api = `
export const api = { screen: { restore: async () => globalThis.screenMain.restore(), save: async (layout) => globalThis.screenMain.save(JSON.parse(JSON.stringify(layout))) }, groups: {} }
export const terminalSupport = null
export const features = { terminal: true, metrics: true, editor: true, containers: true }
`
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

// 화면 소스는 node 쪽 타입 검사에 들어오면 안 되어서 경로를 값으로 넘겨 가져오고, 쓰는 것만 적는다
interface Ui {
  useUi: {
    getState(): { view: unknown; monitoringRange: string; tabs: Record<string, { tabs: { id: string; kind: string }[]; activeId: string }> }
    setState(next: object): void
  }
  openTab(serverId: string, kind: 'monitoring' | 'edit' | 'containers'): void
  openFile(serverId: string, path: string): boolean
  selectServer(serverId: string, tabId?: string): void
  restoreScreen(): Promise<void>
}
/** 새로 켠 화면 */
const screen = async (run: number): Promise<Ui> => (await import(`../../src/renderer/src/stores/ui.ts?run=${run}`)) as Ui

test('모니터링 탭과 고른 기간, 보던 탭이 껐다 켜도 돌아온다', async () => {
  const dir = tempDir()
  const home = makeHome()
  const open = (): { data: ReturnType<typeof createData>; main: ScreenHandlers } => {
    const data = createData({ dir, home, cipher: testCipher, report: () => {} })
    const main = createScreenHandlers(data)
    Object.assign(globalThis, { screenMain: main })
    return { data, main }
  }
  const first = open()
  const saved = await first.data.servers.save({ name: 'web', groupId: 'default', host: '10.0.0.1', port: 22, user: 'u', auth: { kind: 'agent' }, source: 'manual' })
  assert.ok(saved.ok)
  const id = saved.value.id

  const before = await screen(1)
  await before.restoreScreen()
  before.openTab(id, 'edit')
  before.openFile(id, '/etc/hosts')
  before.openTab(id, 'monitoring')
  before.useUi.setState({ monitoringRange: '7d' })
  const written = before.useUi.getState()
  await first.data.screen.idle()

  open()
  const after = await screen(2)
  await after.restoreScreen()
  const now = after.useUi.getState()
  assert.deepEqual(now.tabs[id]!.tabs.map((tab) => tab.id), written.tabs[id]!.tabs.map((tab) => tab.id))
  assert.ok(now.tabs[id]!.tabs.some((tab) => tab.kind === 'monitoring'))
  assert.deepEqual([now.tabs[id]!.activeId, now.monitoringRange, now.view], ['monitoring', '7d', { kind: 'server', serverId: id }])
})

test('컨테이너 탭을 보다가 껐다 켜면 그 탭으로 돌아온다', async () => {
  const dir = tempDir()
  const home = makeHome()
  const open = (): { data: ReturnType<typeof createData> } => {
    const data = createData({ dir, home, cipher: testCipher, report: () => {} })
    Object.assign(globalThis, { screenMain: createScreenHandlers(data) })
    return { data }
  }
  const first = open()
  const saved = await first.data.servers.save({ name: 'web', groupId: 'default', host: '10.0.0.1', port: 22, user: 'u', auth: { kind: 'agent' }, source: 'manual' })
  assert.ok(saved.ok)
  const id = saved.value.id

  const before = await screen(3)
  await before.restoreScreen()
  before.openTab(id, 'containers')
  await first.data.screen.idle()

  open()
  const after = await screen(4)
  await after.restoreScreen()
  const now = after.useUi.getState().tabs[id]!
  assert.equal(now.activeId, 'containers')
  assert.ok(now.tabs.some((tab) => tab.kind === 'containers'))
})

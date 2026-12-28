// 터미널 탭 번호: 지금 있는 탭이 쓰지 않는 가장 작은 번호. 화면의 상태를 그대로 쓰고 api만 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { RestoredScreen } from '../../src/shared/models'

const restored: RestoredScreen = {
  after: 'restart',
  view: 'back',
  servers: { back: { tabs: ['terminal-2', 'terminal-3'], active: 'terminal-2' } },
  terminals: { back: { 'terminal-2': { tmux: true }, 'terminal-3': { tmux: false } } }, suspect: []
}
const api = `
export const api = { screen: { restore: async () => (${JSON.stringify(restored)}), save: async () => {} }, groups: {} }
export const terminalSupport = null
export const features = { terminal: true }
`
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

// 화면 소스는 node 쪽 타입 검사에 들어오면 안 되어서(DOM, @api-impl) 경로를 값으로 넘겨 가져오고, 쓰는 것만 적는다
interface Tab {
  id: string
  kind: string
  leftover?: string
}
interface Store<T> {
  getState(): T
  setState(next: Partial<T>): void
}
interface Ui {
  useUi: Store<{ tabs: Record<string, { tabs: Tab[] }> }>
  tabsOf(tabs: Record<string, { tabs: Tab[] }>, serverId: string): { tabs: Tab[]; activeId: string }
  openTab(serverId: string, kind: 'terminal', leftover?: string): void
  closeTab(serverId: string, tabId: string): void
  removeTab(serverId: string, tabId: string): void
  setTerminalState(serverId: string, tabId: string, state: string, tmux: boolean): void
  restoreScreen(): Promise<void>
}
const load = (name: string) => import(`../../src/renderer/src/stores/${name}.ts`)
const { closeTab, openTab, removeTab, restoreScreen, setTerminalState, tabsOf, useUi } = (await load('ui')) as Ui
const { useData } = (await load('data')) as { useData: Store<{ statuses: Record<string, { kind: 'connected'; since: number }> }> }

const connected = (...ids: string[]): void => useData.setState({ statuses: Object.fromEntries(ids.map((id) => [id, { kind: 'connected' as const, since: 0 }])) })
const numbers = (serverId: string): number[] => tabsOf(useUi.getState().tabs, serverId).tabs.flatMap((tab) => (tab.kind === 'terminal' ? [Number(tab.id.slice(9))] : []))
const open = (serverId: string, leftover?: string): void => openTab(serverId, 'terminal', leftover)

test('되살린 탭이 2, 3이면 새 탭은 1이고 맨 오른쪽에 놓인다', async () => {
  await restoreScreen()
  connected('back')
  open('back')
  assert.deepEqual(numbers('back'), [2, 3, 1])
  open('back')
  assert.deepEqual(numbers('back'), [2, 3, 1, 4])
})

test('닫은 번호를 작은 것부터 다시 쓴다', () => {
  for (const [id, opened, close, expected] of [
    ['a', 2, [1], 1],
    ['b', 3, [2], 2],
    ['c', 3, [1, 2], 1],
    ['d', 2, [1, 2], 1]
  ] as const) {
    connected(id)
    for (let i = 0; i < opened; i++) open(id)
    for (const no of close) removeTab(id, `terminal-${no}`)
    const left = numbers(id)
    open(id)
    assert.deepEqual(numbers(id), [...left, expected], id)
    assert.equal(tabsOf(useUi.getState().tabs, id).activeId, `terminal-${expected}`)
  }
})

test('끊긴 탭과 끝난 탭도 번호를 쓰는 중이고, 남은 터미널을 여는 탭도 같은 규칙이다', () => {
  connected('e')
  open('e')
  open('e')
  open('e')
  setTerminalState('e', 'terminal-1', 'lost', true)
  setTerminalState('e', 'terminal-3', 'exited', false)
  closeTab('e', 'terminal-2')
  open('e', 'key1')
  open('e', 'key2')
  assert.deepEqual(numbers('e'), [1, 3, 2, 4])
  const tab = tabsOf(useUi.getState().tabs, 'e').tabs.find((t) => t.id === 'terminal-2')
  assert.equal(tab?.kind === 'terminal' && tab.leftover, 'key1')
})

// 받은 파일에 표시를 붙였다는 알림은 한 번만. 껐으면 띄우지 않는다. api만 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { DEFAULT_SETTINGS } from '../../src/shared/config/settings'
import type { Transfer } from '../../src/shared/models/transfer'

let claimed = 0
let changed: (all: Transfer[]) => void = () => {}
Object.assign(globalThis, {
  window: { api: { os: 'mac' } },
  document: { activeElement: null, body: null },
  practiceMark: {
    transfers: { onChanged: (cb: typeof changed) => ((changed = cb), () => {}), list: async () => [], takeRestored: async () => [] },
    screen: { claimMarkNotice: async () => ++claimed === 1 }
  }
})
const api = 'export const api = { ...globalThis.practiceMark, files: {}, groups: {} }; export const terminalSupport = null; export const features = { transfer: true }'
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
const { watchTransfers } = (await load('features/transfer/store')) as { watchTransfers(): () => void }
const { useData } = (await load('stores/data')) as { useData: { setState(next: object): void } }
const { setNotifier } = (await load('stores/notices')) as { setNotifier(show: (notice: { title: string; tone: string; body?: string; actions?: { label: string; onClick(): void }[] }) => void, close: (tag: string) => void): void }
const { useUi } = (await load('stores/ui')) as { useUi: { getState(): { view: { kind: string; section?: string } } } }
const { ITEMS, search } = (await load('features/settings/items')) as { ITEMS: { id: string }[]; search(query: string, context: object): { id: string }[] }
const notices: Parameters<Parameters<typeof setNotifier>[0]>[0][] = []
const closed: string[] = []
setNotifier((notice) => void notices.push(notice), (tag) => void closed.push(tag))

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const on = (markDownloads: boolean): void => useData.setState({ settings: { files: { markDownloads, downloadDir: '/x' }, general: { rightPanel: true } } })
const line = (id: number, more: Partial<Transfer>): Transfer => ({ id, serverId: 's', direction: 'download', name: 'a', isFolder: false, files: 1, filesDone: 1, bytes: 1, bytesDone: 1, state: 'done', ...more })
const told = (): typeof notices => notices.filter((notice) => notice.title.includes('인터넷에서 받음'))

test('표시를 붙여 받은 줄이 처음 끝났을 때 한 번만 알리고, [설정 열기]는 파일 설정으로', async () => {
  const stop = watchTransfers()
  await tick()
  const run = async (id: number, more: Partial<Transfer> = {}): Promise<void> => {
    changed([line(id, { state: 'running' })])
    changed([line(id, more)])
    await tick()
  }
  on(true)
  await run(1)
  await run(2, { marked: true, state: 'cancelled' })
  on(false)
  await run(3, { marked: true })
  assert.deepEqual([claimed, told().length], [0, 0])
  on(true)
  await run(4, { marked: true })
  await run(5, { marked: true })
  assert.equal(told().length, 1)
  assert.equal(told()[0]!.body, '앱이나 스크립트를 열 때 macOS가 확인해요. 설정에서 끌 수 있어요')
  assert.equal(told()[0]!.actions![0]!.label, '설정 열기')
  // success는 4초 뒤와 화면을 옮길 때 저절로 닫힌다
  assert.equal(told()[0]!.tone, 'info')
  assert.deepEqual(search('quarantine', { settings: DEFAULT_SETTINGS, servers: [], keys: [], usage: null, app: null }).map((item) => item.id), ['markDownloads'])
  told()[0]!.actions![0]!.onClick()
  assert.deepEqual(closed, ['download-mark'])
  assert.deepEqual([useUi.getState().view.kind, useUi.getState().view.section], ['settings', 'files'])
  assert.ok(ITEMS.some((item) => item.id === 'markDownloads'))
  stop()
})

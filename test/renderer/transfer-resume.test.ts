// 멈춘 줄과 묻는 줄의 글·색·단추, 알림, 새 줄과 포커스가 갈 곳
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'
import type { Server } from '../../src/shared/models'
import type { Transfer } from '../../src/shared/models/transfer'

const resumed: unknown[][] = []
let changed = (_all: Transfer[]): void => {}
const restored: Transfer[] = []
Object.assign(globalThis, {
  window: { api: { os: 'mac' } },
  practiceTransfers: {
    onChanged: (cb: (all: Transfer[]) => void) => ((changed = cb), () => {}),
    list: async () => [],
    takeRestored: async () => restored.splice(0),
    resume: async (...args: unknown[]) => void resumed.push(args),
    resumeAll: async (...args: unknown[]) => void resumed.push(args)
  }
})
const api = 'export const api = { transfers: globalThis.practiceTransfers, files: {}, groups: {}, settings: {} }; export const terminalSupport = null; export const features = { transfer: true }'
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
const format = (await load('features/transfer/format')) as typeof import('../../src/renderer/src/features/transfer/format')
const { watchTransfers } = (await load('features/transfer/store')) as { watchTransfers(): () => void }
const { useData } = (await load('stores/data')) as { useData: { setState(next: { loaded: boolean; servers: Server[] }): void } }
interface Notice {
  tag?: string
  title: string
  body?: string
  actions?: { label: string; onClick(): void }[]
}
const { setNotifier } = (await load('stores/notices')) as { setNotifier(show: (notice: Notice) => void, close: (tag: string) => void, update?: (tag: string, notice: Notice) => void): void }
const { useUi } = (await load('stores/ui')) as { useUi: { getState(): { view: { kind: string; serverId?: string } } } }

const line = (more: Partial<Transfer> = {}): Transfer => ({ id: 1, serverId: 's', direction: 'upload', name: 'dump.sql', isFolder: false, files: 1, filesDone: 0, bytes: 100, bytesDone: 41, state: 'paused', ...more })
const shown = (one: Transfer) => [format.detailText(one, undefined), format.toneOf(one), format.actionOf(one)?.label]

test('멈춘 줄의 글과 색과 단추', () => {
  assert.deepEqual(shown(line({ auto: true })), ['연결이 끊겨서 멈췄어요 · 41%\u2060부터 이어서 업로드해요', 'danger', '이어서 업로드'])
  assert.deepEqual(shown(line({ message: '서버에 공간이 부족해요' })), ['서버에 공간이 부족해요', 'danger', '이어서 업로드'])
  assert.deepEqual(shown(line()), ['멈춤 · 41%\u2060부터 이어서 업로드해요', 'plain', '이어서 업로드'])
  assert.deepEqual(shown(line({ direction: 'download', bytesDone: 0 })), ['멈춤 · 처음부터 다운로드해요', 'plain', '이어서 다운로드'])
})

test('묻는 줄과 실패한 줄', () => {
  const source = line({ state: 'asking', ask: { kind: 'source', count: 1 } })
  assert.deepEqual(shown(source), ['이 Mac의 파일이 그사이 바뀌었어요', 'warning', '처음부터 다시 업로드'])
  assert.deepEqual(shown({ ...source, direction: 'download' }), ['서버의 파일이 그사이 바뀌었어요', 'warning', '처음부터 다시 다운로드'])
  assert.deepEqual(shown(line({ state: 'asking', ask: { kind: 'target', count: 1 } })), ['덮어쓸 파일이 그사이 바뀌었어요', 'warning', '그래도 덮어쓰기'])
  const many = line({ state: 'asking', isFolder: true, ask: { kind: 'target', count: 3, places: ['a/b', 'c'] } })
  // 폴더는 어느 쪽의 몇 개인지 말한다
  const sends = line({ state: 'asking', isFolder: true, ask: { kind: 'source', count: 2 } })
  assert.deepEqual(shown(many), ['덮어쓸 파일 3개가 그사이 바뀌었어요', 'warning', '그래도 덮어쓰기'])
  assert.deepEqual(shown(sends), ['올릴 파일 2개가 그사이 바뀌었어요', 'warning', '바뀐 파일만 다시 업로드'])
  assert.deepEqual(shown({ ...sends, direction: 'download' }), ['서버의 파일 2개가 그사이 바뀌었어요', 'warning', '바뀐 파일만 다시 다운로드'])
  assert.equal(format.detailTitle(many, '덮어쓸 파일 3개가 그사이 바뀌었어요'), '덮어쓸 파일 3개가 그사이 바뀌었어요\na/b\nc\n외 1개')
  assert.deepEqual(shown(line({ state: 'stopped', message: '파일 1개를 못 올렸어요', left: 1 })), ['파일 1개를 못 올렸어요', 'danger', '다시 시도'])
  assert.equal(format.actionOf(line({ state: 'stopped' })), undefined)
  assert.equal(format.actionOf(line({ state: 'running' })), undefined)
})

test('한꺼번에 생긴 것 가운데 첫 줄, 줄이 없어지면 다음 줄이나 앞 줄', () => {
  assert.equal(format.firstNew([4, 1, 3, 2], 1), 2)
  assert.equal(format.firstNew([1, 2], 2), undefined)
  assert.deepEqual([format.neighbor([3, 5, 9], 5), format.neighbor([3, 5, 9], 9), format.neighbor([3], 3)], [9, 5, undefined])
  // 지운 줄이 아직 화면에 남아 있어도 그리로 가지 않는다
  assert.deepEqual([format.besides([3, 5, 9], new Set([5, 9]), 9), format.besides([3, 5, 9], new Set([3, 5, 9]), 9)], [3, undefined])
})

let stopWatching = (): void => {}
// 도는 줄이 있으면 속도를 다시 재는 타이머가 남는다
after(() => stopWatching())

test('켤 때의 멈춘 줄은 하나로 알리고, [모두 이어서]는 서버마다 한 번', async () => {
  const notices: Notice[] = []
  const closed: string[] = []
  setNotifier((notice) => void notices.push(notice), (tag) => void closed.push(tag))
  restored.push(line(), line({ id: 2, name: 'b' }), line({ id: 3, serverId: 't' }))
  useData.setState({ loaded: false, servers: [] })
  stopWatching = watchTransfers()
  await new Promise((resolve) => setImmediate(resolve))
  // 서버 이름을 읽은 뒤에
  assert.equal(notices.length, 0)
  useData.setState({ loaded: true, servers: [{ id: 's', name: 'web' } as Server] })
  assert.deepEqual(notices.map(({ title, body }) => [title, body]), [['멈춘 전송이 3개 있어요', 'web · dump.sql 외 2개']])
  assert.deepEqual(notices[0]!.actions!.map((action) => action.label), ['모두 이어서', '보기'])
  notices[0]!.actions![0]!.onClick()
  assert.deepEqual(resumed, [['s'], ['t']])
  notices[0]!.actions![1]!.onClick()
  assert.deepEqual(useUi.getState().view, { kind: 'server', serverId: 's' })
})

test('켤 때의 알림은 센 줄을 모두 이어 했거나 취소했으면 닫힌다', () => {
  const closed: string[] = []
  const updated: [string, Notice][] = []
  setNotifier(() => assert.fail('새 알림으로 다시 띄우지 않는다'), (tag) => void closed.push(tag), (tag, notice) => void updated.push([tag, notice]))
  const three = [line(), line({ id: 2 }), line({ id: 3, serverId: 't', name: 'last' })]
  changed(three)
  assert.equal(updated.length, 0)
  const left = [line({ state: 'running' }), line({ id: 2, state: 'cancelled' }), three[2]!]
  changed(left)
  changed(left)
  assert.ok(!closed.includes('transfer-restored'))
  // 남은 것으로 제목과 글과 [모두 이어서]가 바뀐다
  assert.deepEqual(updated.map(([tag, notice]) => [tag, notice.title, notice.body]), [['transfer-restored', '멈춘 전송이 1개 있어요', ' · last']])
  const before = resumed.length
  updated[0]![1].actions![0]!.onClick()
  assert.deepEqual(resumed.slice(before), [['t']])
  changed([line({ state: 'running' }), line({ id: 3, serverId: 't', state: 'waiting' })])
  assert.equal(closed.filter((tag) => tag === 'transfer-restored').length, 1)
})

test('보고 있지 않은 서버의 물음과 눌러야 하는 멈춤만 알리고, 풀리면 닫는다', () => {
  const notices: Notice[] = []
  const closed: string[] = []
  setNotifier((notice) => void notices.push(notice), (tag) => void closed.push(tag))
  const running = [1, 2, 3].map((id) => line({ id, serverId: 'other', state: 'running' }))
  changed(running)
  changed([{ ...running[0]!, state: 'paused', auto: true }, { ...running[1]!, state: 'paused', message: '서버에 공간이 부족해요' }, { ...running[2]!, state: 'asking', ask: { kind: 'source', count: 1 } }])
  assert.deepEqual(notices.map((one) => [one.tag, one.actions?.[0]?.label]), [['transfer:2', '보기'], ['transfer:3', '보기']])
  changed(running)
  assert.deepEqual(closed, ['transfer:2', 'transfer:3'])
})

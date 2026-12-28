// 전송 시작의 순서: 살펴보는 동안 누른 것은 차례를 기다리고, 같은 이름 창의 제목과 번호, 목록의 차례. api만 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { Result, Server } from '../../src/shared/models'
import type { DownloadLook, NameAnswer, SameName, Transfer } from '../../src/shared/models/transfer'

const looks: { paths: string[]; answer: (result: Result<DownloadLook>) => void }[] = []
const started: { ticket: number; answers: NameAnswer[] }[] = []
Object.assign(globalThis, {
  window: { api: { os: 'mac' } },
  document: { activeElement: null, body: null },
  practiceTransfers: {
    look: (_id: string, paths: string[]) => new Promise((answer) => looks.push({ paths, answer: answer as (result: Result<DownloadLook>) => void })),
    // main처럼: 살펴보는 것을 그만두면 그 답은 cancelled
    lookCancel: async () => looks.at(-1)?.answer({ ok: false, code: 'cancelled', message: '' }),
    start: async (_id: string, ticket: number, answers: NameAnswer[]) => (started.push({ ticket, answers }), { ok: true, value: [ticket] })
  }
})
const api = 'export const api = { transfers: globalThis.practiceTransfers, files: {}, groups: {} }; export const terminalSupport = null; export const features = { transfer: true }'
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

interface Store<T> {
  getState(): T
  setState(next: Partial<T>): void
}
interface Asked {
  title: string
  note?: string
  answer(answer: { do: string; name: string; all: boolean } | undefined): void
}
const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
const { download, cancelTransferLook, useTransfers } = (await load('features/transfer/store')) as {
  download(serverId: string, paths: string[]): Promise<void>
  cancelTransferLook(serverId: string): void
  useTransfers: Store<{ queued: Record<string, number> }>
}
const { useData } = (await load('stores/data')) as { useData: Store<{ loaded: boolean; servers: Server[] }> }
const { useSameName } = (await load('features/sameName/store')) as { useSameName: Store<{ asked: Asked | null }> }
const { setNotifier } = (await load('stores/notices')) as { setNotifier(show: (notice: { title: string; actions?: { label: string; onClick(): void }[] }) => void, close: () => void): void }
const { useUi } = (await load('stores/ui')) as { useUi: Store<{ view: { kind: string; section?: string } }> }
const { ordered } = (await load('features/transfer/format')) as { ordered(all: Transfer[], held?: number[]): Transfer[] }

useData.setState({ loaded: true, servers: [{ id: 's', name: 's', host: 'h', port: 22, user: 'u' } as Server] })
const notices: { title: string; actions?: { label: string; onClick(): void }[] }[] = []
setNotifier((notice) => void notices.push(notice), () => {})

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const found = (ticket: number, same: SameName[] = []): Result<DownloadLook> => ({ ok: true, value: { ticket, files: 1, bytes: 1, same, skipped: { links: 0, special: 0, badName: 0, denied: 0 } } })
const queued = (): number => useTransfers.getState().queued['s'] ?? 0

test('살펴보는 동안 누른 다른 것은 기다렸다가 하고, 똑같은 것만 흘린다. [취소]는 지금 것만', async () => {
  const all = [download('s', ['/a']), download('s', ['/b', '/c']), download('s', ['/a']), download('s', ['/c', '/b']), download('s', ['/d'])]
  await tick()
  assert.deepEqual([looks.map((one) => one.paths), queued()], [[['/a']], 2])
  cancelTransferLook('s')
  await tick()
  assert.deepEqual([looks.map((one) => one.paths), queued()], [[['/a'], ['/b', '/c']], 1])
  // 그만둔 것은 곧 다시 누를 수 있다
  all.push(download('s', ['/a']))
  looks[1]!.answer(found(2))
  await tick()
  looks[2]!.answer(found(3))
  await tick()
  looks[3]!.answer(found(4))
  await Promise.all(all)
  assert.deepEqual([looks.map((one) => one.paths.join()), started.map((one) => one.ticket), queued()], [['/a', '/b,/c', '/d', '/a'], [2, 3, 4], 0])
})

const same = (key: number, existing: SameName['existing'], more: Partial<SameName> = {}): SameName => ({ key, path: `n${key}`, name: `n${key}`, incoming: 'file', existing, canMerge: false, canOverwrite: existing === 'file', suggested: `n${key} (1)`, there: { size: 1, modifiedAt: 1 }, coming: { size: 1, modifiedAt: 1 }, ...more })

test('창 제목은 받는 쪽에 있는 것의 종류이고, 번호는 실제로 묻는 것만 센다', async () => {
  looks.length = 0
  // 0: 폴더(건너뛰면 안의 2개는 묻지 않는다), 3: 링크, 4: 파일
  const list = [same(0, 'dir', { incoming: 'dir', canMerge: true }), same(1, 'file', { within: 0 }), same(2, 'file', { within: 0 }), same(3, 'other'), same(4, 'file')]
  const done = download('s', ['/e'])
  await tick()
  looks[0]!.answer(found(9, list))
  const seen: [string, string | undefined][] = []
  for (let n = 0; n < 3; n++) {
    await tick()
    const asked = useSameName.getState().asked!
    seen.push([asked.title, asked.note])
    asked.answer({ do: 'skip', name: '', all: false })
  }
  await done
  assert.deepEqual(seen, [
    ['같은 이름의 폴더가 있어요', '같은 이름 5개 중 1번째'],
    ['같은 이름이 있어요', '같은 이름 3개 중 2번째'],
    ['같은 이름의 파일이 있어요', '같은 이름 3개 중 3번째']
  ])
})

test('받는 폴더가 없다는 알림에는 [설정 열기]가 있고 파일 칸으로 간다', async () => {
  looks.length = 0
  const done = download('s', ['/f'])
  await tick()
  looks[0]!.answer({ ok: false, code: 'folder-missing', message: '다운로드 폴더가 없어요. 설정에서 다시 골라 주세요' })
  await done
  const [notice] = notices.splice(0)
  assert.equal(notice!.actions?.[0]!.label, '설정 열기')
  notice!.actions![0]!.onClick()
  assert.deepEqual([useUi.getState().view.kind, useUi.getState().view.section], ['settings', 'files'])
})

test('목록은 도는 것·기다리는 것(시작한 차례), 멈춘 것, 끝난 것·취소한 것(새것이 위). 누르는 동안은 그대로', () => {
  const row = (id: number, state: Transfer['state']): Transfer => ({ id, serverId: 's', direction: 'upload', name: `${id}`, isFolder: false, files: 1, filesDone: 0, bytes: 1, bytesDone: 0, state })
  const rows = [row(1, 'done'), row(2, 'running'), row(3, 'stopped'), row(4, 'cancelled'), row(5, 'waiting'), row(6, 'running')]
  const ids = (all: Transfer[]): number[] => all.map((one) => one.id)
  assert.deepEqual(ids(ordered(rows)), [2, 5, 6, 3, 4, 1])
  // 지운 줄은 빠지고 새 줄은 뒤에 붙는다
  assert.deepEqual(ids(ordered([...rows.filter((one) => one.id !== 3), row(7, 'running')], [1, 2, 3, 4, 5, 6])), [1, 2, 4, 5, 6, 7])
})

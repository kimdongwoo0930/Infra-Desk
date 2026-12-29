// 관리자 권한 업로드·다운로드의 순서: 창을 몇 번, 어느 차례로 띄우고 무엇을 부르는지. api만 가짜이고,
// 화면이 보낸 값은 main의 진짜 검사(createFileHandlers, createTransferHandlers)를 지난다
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'
import { createFileHandlers } from '../../src/main/ipc/fileHandlers'
import { createTransferHandlers } from '../../src/main/ipc/transferHandlers'
import type { Result, Server } from '../../src/shared/models'
import type { DownloadLook, Transfer } from '../../src/shared/models/transfer'

const calls: unknown[][] = []
const call = (...args: unknown[]): void => void calls.push(args)
/** 시험마다 바꾸는 답 */
let looked: Result<DownloadLook>
let asks = { password: true, confirmed: false }
let lines: Transfer[] = []
/** 창을 거쳐야 하는 줄 */
let locked = new Set<number>()

const found = (ticket: number, more: Partial<DownloadLook> = {}): Result<DownloadLook> => ({ ok: true, value: { ticket, files: 1, bytes: 1, same: [], skipped: { links: 0, special: 0, badName: 0, denied: 0 }, ...more } })
const needAdmin = { ok: false as const, code: 'need-admin', message: '', asked: 9 }

/** sudoAsks가 이만큼은 실패한다 */
let broken = 0

const data = { servers: { get: (id: string) => (id === 's' ? ({ id } as Server) : undefined) } } as unknown as Parameters<typeof createFileHandlers>[1]
const transfers = createTransferHandlers(
  {
    look: async (_id: string, paths: string[]) => (call('look', paths), looked),
    lookUpload: async (_id: string, folder: string) => (call('lookUpload', folder), looked),
    lookAsAdmin: async (_id: string, asked: number) => (call('lookAsAdmin', asked), found(2, { admin: true })),
    lookCancel: () => call('lookCancel'),
    start: async (_id: string, ticket: number) => (call('start', ticket), { ok: true, value: [ticket] }),
    resume: (id: number, answer?: string, count?: number, asAdmin?: boolean) => {
      call('resume', id, answer, count, asAdmin === true)
      if (!asAdmin && locked.has(id)) return needAdmin
      lines = lines.map((line) => (line.id === id ? { ...line, state: 'waiting', needsPassword: undefined } : line))
      return { ok: true, value: true }
    },
    resumeAll: () => call('resumeAll'),
    list: () => lines
  } as unknown as Parameters<typeof createTransferHandlers>[0],
  data,
  async () => null,
  async () => null
)
const files = createFileHandlers(
  { sudoAsks: async () => (broken-- > 0 ? { ok: false, code: 'failed', message: '물을 수 없어요' } : { ok: true, value: asks }), unlockCancel: () => {} } as unknown as Parameters<typeof createFileHandlers>[0],
  data
)

/** preload를 지난 것처럼 모두 약속을 돌려준다 */
const invoked = <T extends object>(handlers: T): T => Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, async (...args: unknown[]) => (handler as (...all: unknown[]) => unknown)(...args)])) as T

Object.assign(globalThis, {
  window: { api: { os: 'mac' } },
  document: { activeElement: null, body: null },
  practice: {
    // File을 이 PC의 경로로 바꾸는 것은 preload의 일이다
    transfers: invoked({ ...transfers, lookUpload: (id: string, folder: string) => transfers.lookUpload(id, folder, ['/tmp/picked']) }),
    files: invoked(files)
  }
})
const api = 'export const api = { transfers: globalThis.practice.transfers, files: globalThis.practice.files, groups: {} }; export const terminalSupport = null; export const features = { transfer: true }'
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
interface Ask {
  work?: string
  path: string
  needsPassword: boolean
  transfer?: { items: string[]; denied?: number; retry?: boolean }
  without?: () => void
  done(ok: boolean): void
}
const { download, uploadFiles, resumeTransfer, retryAsAdmin, resumeAll } = (await load('features/transfer/store')) as {
  download(serverId: string, paths: string[]): Promise<void>
  uploadFiles(serverId: string, folder: string, files: File[]): Promise<void>
  resumeTransfer(line: Transfer, answer?: 'source' | 'target', count?: number): Promise<void>
  retryAsAdmin(line: Transfer): Promise<void>
  resumeAll(...serverIds: string[]): Promise<void>
}
const { useSudo } = (await load('features/sudo/ask')) as { useSudo: { getState(): { asking: Ask | null } } }
const { actionOf, detailText, skippedText } = (await load('features/transfer/format')) as {
  actionOf(line: Transfer): unknown
  detailText(line: Transfer, speed: number | undefined): string
  skippedText(skipped: Transfer['skipped']): string | undefined
}
const { useData } = (await load('stores/data')) as { useData: { setState(next: { loaded: boolean; servers: Server[] }): void } }
const { setNotifier } = (await load('stores/notices')) as { setNotifier(show: (notice: { title: string }) => void, close: () => void): void }

useData.setState({ loaded: true, servers: [{ id: 's', name: 's', host: 'h', port: 22, user: 'u' } as Server] })
const notices: string[] = []
setNotifier((notice) => void notices.push(notice.title), () => {})

beforeEach(() => {
  calls.length = 0
  notices.length = 0
  broken = 0
  asks = { password: true, confirmed: false }
  locked = new Set()
  lines = []
})

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const settle = async (): Promise<void> => {
  for (let n = 0; n < 10; n++) await tick()
}
const window_ = (): Ask | null => useSudo.getState().asking
const names = (): unknown[] => calls.map(([name]) => name)
const file = [{} as File]

test('업로드: 창을 닫으면 lookCancel을 부르고 아무것도 시작하지 않고 알리지 않는다', async () => {
  looked = needAdmin
  const done = uploadFiles('s', '/etc', file)
  await settle()
  assert.deepEqual([window_()?.work, window_()?.transfer?.items, window_()?.needsPassword], ['upload', ['/etc'], true])
  window_()!.done(false)
  await done
  assert.deepEqual([names(), notices], [['lookUpload', 'lookCancel'], []])
})

test('업로드: 그러라고 하면 다시 훑어 시작하고, 15분 안의 같은 폴더는 창이 없다', async () => {
  looked = needAdmin
  const first = uploadFiles('s', '/etc', file)
  await settle()
  window_()!.done(true)
  await first
  assert.deepEqual(calls.slice(1), [['lookAsAdmin', 9], ['start', 2]])

  calls.length = 0
  asks = { password: false, confirmed: true }
  await uploadFiles('s', '/etc', file)
  assert.deepEqual([window_(), names()], [null, ['lookUpload', 'lookAsAdmin', 'start']])
})

test('다운로드: [빼고 다운로드]는 앞의 것 그대로 가고 관리자로 다시 훑지 않는다', async () => {
  looked = found(1, { needsAdmin: true, skipped: { links: 0, special: 0, badName: 0, denied: 3 } })
  const done = download('s', ['/a', '/b'])
  await settle()
  assert.deepEqual([window_()?.work, window_()?.transfer], ['download', { items: ['/a', '/b'], denied: 3 }])
  window_()!.without!()
  await done
  assert.deepEqual(calls.slice(1), [['start', 1]])

  calls.length = 0
  const admin = download('s', ['/c'])
  await settle()
  window_()!.done(true)
  await admin
  // needsAdmin은 ticket이 번호다
  assert.deepEqual(calls.slice(1), [['lookAsAdmin', 1], ['start', 2]])

  calls.length = 0
  const closed = download('s', ['/d'])
  await settle()
  window_()!.done(false)
  await closed
  assert.deepEqual([names(), notices], [['look', 'lookCancel'], []])
})

test('다운로드: 확인은 묻지 않는다', async () => {
  looked = needAdmin
  asks = { password: false, confirmed: false }
  await download('s', ['/e'])
  assert.deepEqual([window_(), names()], [null, ['look', 'lookAsAdmin', 'start']])
})

const paused = (id: number, more: Partial<Transfer> = {}): Transfer => ({ id, serverId: 's', direction: 'upload', folder: '/etc', name: `n${id}`, isFolder: false, files: 1, filesDone: 0, bytes: 100, bytesDone: 41, state: 'paused', admin: true, needsPassword: true, ...more })

test('[모두 이어서]는 묻지 않고 할 수 있는 것을 먼저 하고, 같은 폴더의 줄이 여럿이어도 창은 한 번이다', async () => {
  lines = [paused(1), paused(2), paused(3, { folder: '/srv' })]
  locked = new Set([1, 2, 3])
  const done = resumeAll('s')
  await settle()
  assert.deepEqual([window_()?.transfer?.items, names()], [['/etc'], ['resumeAll', 'resume']])
  window_()!.done(true)
  await settle()
  // 다른 폴더는 따로 확인한다
  assert.deepEqual(window_()?.transfer?.items, ['/srv'])
  window_()!.done(true)
  await done
  assert.deepEqual(calls.filter(([name, , , , asAdmin]) => name === 'resume' && asAdmin).map(([, id]) => id), [1, 2, 3])
})

test('[모두 이어서]의 다운로드 창 하나는 맡는 줄을 모두 보인다. 창이 뜬 뒤에 생긴 줄은 맡지 않는다', async () => {
  const down = (id: number): Transfer => paused(id, { direction: 'download', folder: undefined })
  lines = [down(1), down(2)]
  locked = new Set([1, 2, 3])
  const done = resumeAll('s')
  await settle()
  assert.deepEqual(window_()?.transfer?.items, ['n1', 'n2'])
  lines = [...lines, down(3)]
  window_()!.done(true)
  await done
  assert.equal(window_(), null)
  assert.deepEqual(calls.filter(([name, , , , asAdmin]) => name === 'resume' && asAdmin).map(([, id]) => id), [1, 2])
})

test('[모두 이어서]는 창을 띄우지 못한 줄은 알리고 다음 줄로 간다', async () => {
  lines = [paused(1, { direction: 'download', folder: undefined }), paused(2)]
  locked = new Set([1, 2])
  broken = 1
  const done = resumeAll('s')
  await settle()
  assert.deepEqual([notices, window_()?.work], [['물을 수 없어요'], 'upload'])
  window_()!.done(true)
  await done
  assert.deepEqual(calls.filter(([name, , , , asAdmin]) => name === 'resume' && asAdmin).map(([, id]) => id), [2])
})

test('[모두 이어서]의 창을 닫으면 거기서 그만둔다', async () => {
  lines = [paused(1), paused(2, { folder: '/srv' })]
  locked = new Set([1, 2])
  const done = resumeAll('s')
  await settle()
  window_()!.done(false)
  await done
  assert.deepEqual([window_(), names()], [null, ['resumeAll', 'resume']])
})

test('답하는 단추는 창을 거쳐도 답을 잃지 않는다. 읽어 온 다운로드 줄은 비밀번호가 필요 없어도 창을 거친다', async () => {
  locked = new Set([1])
  asks = { password: false, confirmed: false }
  const done = resumeTransfer(paused(1, { direction: 'download', state: 'asking', ask: { kind: 'target', count: 2 } }), 'target', 2)
  await settle()
  assert.deepEqual([window_()?.work, window_()?.needsPassword], ['download', false])
  window_()!.done(true)
  await done
  assert.deepEqual(calls, [['resume', 1, 'target', 2, false], ['resume', 1, 'target', 2, true]])
})

test('[관리자로 다시 시도]: 창을 닫으면 부르지 않고, 그러라고 하면 관리자로 이어 한다', async () => {
  const line = paused(1, { state: 'stopped', admin: undefined, needsPassword: undefined, canAdmin: true, left: 1 })
  assert.deepEqual(actionOf(line), { label: '관리자로 다시 시도', admin: true, hint: '관리자 권한으로 다시 시도' })
  const closed = retryAsAdmin(line)
  await settle()
  window_()!.done(false)
  await closed
  assert.deepEqual(calls, [])
  const done = retryAsAdmin(line)
  await settle()
  // 실패한 줄의 창은 '이 폴더'라고 하지 않는다
  assert.equal(window_()!.transfer?.retry, true)
  window_()!.done(true)
  await done
  assert.deepEqual(calls, [['resume', 1, undefined, undefined, true]])
})

test('확인이 필요한 줄의 글과 건너뛴 것의 글', () => {
  assert.equal(detailText(paused(1), undefined), '관리자 권한 확인이 필요해요 · 41%\u2060부터 이어서 업로드해요')
  assert.equal(skippedText({ links: 0, special: 0, badName: 0, denied: 2 }), '권한 없는 것 2개는 건너뛰었어요')
})

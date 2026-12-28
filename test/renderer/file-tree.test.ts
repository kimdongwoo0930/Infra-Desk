// 파일 트리의 화면 상태: 늦게 온 답, 사라진 폴더, 첫 읽기 실패 뒤 다시 시도. 화면의 상태를 그대로 쓰고 api만 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { FileEntry, FileList, Result, Server } from '../../src/shared/models'

type Answer<T> = (result: Result<T>) => void
const asked: { path: string; answer: Answer<FileList> }[] = []
let home: Result<string> = { ok: true, value: '/h' }
let homes = 0
Object.assign(globalThis, {
  practiceFiles: {
    home: async () => (homes++, home),
    list: (_id: string, path: string) => new Promise((answer) => asked.push({ path, answer: answer as Answer<FileList> }))
  }
})
const api = `export const api = { files: globalThis.practiceFiles, groups: {} }; export const terminalSupport = null; export const features = { files: true }`
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

interface Tree {
  root: string
  expanded: Record<string, boolean>
  folders: Record<string, { entries?: FileEntry[]; error?: string; loading: boolean }>
}
interface Store<T> {
  getState(): T
  setState(next: Partial<T>): void
}
interface Files {
  useFiles: Store<{ trees: Record<string, Tree>; failed: Record<string, string>; busy: Record<string, { refresh?: boolean; go?: string }> }>
  openTree(id: string): Promise<void>
  retryTree(id: string): void
  refreshTree(id: string): void
  readFolder(id: string, path: string): Promise<void>
  toggleFolder(id: string, path: string): void
  goToPath(id: string, input: string): Promise<string | null>
}
const load = (name: string) => import(`../../src/renderer/src/stores/${name}.ts`)
const { goToPath, openTree, readFolder, refreshTree, retryTree, toggleFolder, useFiles } = (await load('files')) as Files
const { useData } = (await load('data')) as { useData: Store<{ loaded: boolean; servers: Server[] }> }

const entry = (folder: string, name: string, kind: FileEntry['kind'] = 'dir'): FileEntry => ({ name, path: `${folder}/${name}`, kind, size: 0, modifiedAt: 0, mode: 0, uid: 0, gid: 0 })
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}
/** 그 폴더를 물은 것 중 가장 먼저 것에 답한다 */
async function answer(path: string, names: string[] | string): Promise<void> {
  const at = asked.findIndex((a) => a.path === path)
  assert.ok(at >= 0, `${path}를 묻지 않았어요: ${asked.map((a) => a.path)}`)
  const [one] = asked.splice(at, 1)
  one!.answer(typeof names === 'string' ? { ok: false, code: 'x', message: names } : { ok: true, value: { path, entries: names.map((n) => entry(path, n)), truncated: false } })
  await settle()
}
const tree = (id = 's'): Tree => useFiles.getState().trees[id]!
const names = (path: string): string[] | undefined => tree().folders[path]?.entries?.map((e) => e.name)

async function opened(): Promise<void> {
  asked.length = 0
  useFiles.setState({ trees: {}, failed: {}, busy: {} })
  void openTree('s')
  await settle()
  await answer('/h', ['a', 'b'])
}

test('첫 읽기가 실패하면 스스로 다시 하지 않고, [다시 시도]로 읽는다', async () => {
  home = { ok: false, code: 'no-sftp', message: '이 서버는 SFTP를 지원하지 않아요' }
  homes = 0
  await openTree('s')
  await openTree('s')
  assert.deepEqual([homes, useFiles.getState().failed['s'], useFiles.getState().trees['s']], [1, '이 서버는 SFTP를 지원하지 않아요', undefined])
  home = { ok: true, value: '/h' }
  retryTree('s')
  await settle()
  await answer('/h', ['a'])
  assert.deepEqual([homes, useFiles.getState().failed['s'], names('/h')], [2, undefined, ['a']])
})

test('폴더 읽기가 실패해도 다시 열 때까지 두고, 누르면 다시 읽는다', async () => {
  await opened()
  toggleFolder('s', '/h/a')
  await answer('/h/a', '폴더를 읽지 못했어요')
  await openTree('s')
  assert.equal(asked.length, 0)
  toggleFolder('s', '/h/a')
  toggleFolder('s', '/h/a')
  await answer('/h/a', ['x'])
  assert.deepEqual(names('/h/a'), ['x'])
})

test('다시 읽는 동안 이전 값을 두고, 늦게 온 옛 답은 버린다', async () => {
  await opened()
  refreshTree('s')
  assert.deepEqual(names('/h'), ['a', 'b'])
  // [새로고침]은 도는 동안 겹치지 않으므로 같은 폴더를 바로 한 번 더 읽는다
  void readFolder('s', '/h')
  const [old, fresh] = asked.splice(0)
  fresh!.answer({ ok: true, value: { path: '/h', entries: [entry('/h', 'new')], truncated: false } })
  await settle()
  old!.answer({ ok: true, value: { path: '/h', entries: [entry('/h', 'old')], truncated: false } })
  await settle()
  assert.deepEqual(names('/h'), ['new'])
})

test('사라진 폴더는 그 아래까지 펼침에서 빼고, 늦게 온 그 폴더의 답은 버린다', async () => {
  await opened()
  toggleFolder('s', '/h/a')
  await answer('/h/a', ['deep'])
  toggleFolder('s', '/h/a/deep')
  await answer('/h/a/deep', ['x'])
  toggleFolder('s', '/h/b')
  await answer('/h/b', [])
  refreshTree('s')
  await answer('/h', ['b'])
  await answer('/h/a', '없는 폴더예요')
  await answer('/h/a/deep', ['x'])
  assert.deepEqual(tree().expanded, { '/h/b': true })
  assert.deepEqual(Object.keys(tree().folders).sort(), ['/h', '/h/b'])
})

test('직접 간 경로는 main이 정리한 것을 쓰고, 먼저 물은 것의 늦은 답은 버린다', async () => {
  await opened()
  const first = goToPath('s', '/first')
  const second = goToPath('s', '~/../var//log/')
  await settle()
  const [one, two] = asked.splice(0)
  assert.equal(two!.path, '/h/../var//log/')
  two!.answer({ ok: true, value: { path: '/var/log', entries: [], truncated: false } })
  assert.equal(await second, null)
  one!.answer({ ok: true, value: { path: '/first', entries: [], truncated: false } })
  assert.equal(await first, null)
  assert.equal(tree().root, '/var/log')
  assert.equal(await goToPath('s', 'relative'), '/로 시작하는 경로를 넣어주세요')
})

test('로그인에 쓰는 것이 바뀌면 처음부터 읽는다', async () => {
  const server = { id: 's', name: 'n', host: 'h', port: 22, user: 'u', auth: { kind: 'agent' } } as unknown as Server
  useData.setState({ loaded: true, servers: [server] })
  await opened()
  useData.setState({ servers: [{ ...server, name: 'renamed' }] })
  assert.ok(useFiles.getState().trees['s'])
  useData.setState({ servers: [{ ...server, user: 'root' }] })
  assert.equal(useFiles.getState().trees['s'], undefined)
})

test('새로고침은 도는 동안 다시 누른 것을 흘리고, 답이 다 오면 busy가 풀린다. 같은 경로 이동도 한 번만 묻는다', async () => {
  await opened()
  const busy = (): number => Number(Boolean(useFiles.getState().busy['s']?.refresh)) + Number(useFiles.getState().busy['s']?.go !== undefined)
  refreshTree('s')
  refreshTree('s')
  assert.deepEqual([asked.length, busy()], [1, 1])
  await answer('/h', ['a'])
  await settle()
  assert.equal(busy(), 0)
  const first = goToPath('s', '/x')
  const second = goToPath('s', '/x')
  assert.deepEqual([asked.length, busy()], [1, 1])
  await answer('/x', ['y'])
  assert.deepEqual([await first, await second], [null, null])
  await settle()
  assert.equal(busy(), 0)
})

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

interface TreeLayout {
  root: string
  expanded: string[]
  selected: string | null
}
interface Tree {
  selected: string | null
  reveal?: string | null
  root: string
  expanded: Record<string, boolean>
  folders: Record<string, { entries?: FileEntry[]; error?: string; loading: boolean }>
}
interface Store<T> {
  getState(): T
  setState(next: Partial<T>): void
}
interface Files {
  useFiles: Store<{ trees: Record<string, Tree>; failed: Record<string, string>; busy: Record<string, { refresh?: boolean; go?: string }>; saved: Record<string, TreeLayout> }>
  openTree(id: string): Promise<void>
  retryTree(id: string): void
  refreshTree(id: string): void
  readFolder(id: string, path: string): Promise<void>
  toggleFolder(id: string, path: string): void
  goToPath(id: string, input: string): Promise<string | null>
  goUp(id: string): Promise<string | null>
  restoreTrees(saved: Record<string, TreeLayout>): void
  treeLayouts(state: unknown): Record<string, TreeLayout>
}
const load = (name: string) => import(`../../src/renderer/src/stores/${name}.ts`)
const { goUp, restoreTrees, treeLayouts, goToPath, openTree, readFolder, refreshTree, retryTree, toggleFolder, useFiles } = (await load('files')) as Files
const { compareNames } = (await load('../lib/fileOrder')) as { compareNames: (a: string, b: string) => number }
const { useData } = (await load('data')) as { useData: Store<{ loaded: boolean; servers: Server[] }> }

const entry = (folder: string, name: string, kind: FileEntry['kind'] = 'dir'): FileEntry => ({ name, path: `${folder === '/' ? '' : folder}/${name}`, kind, size: 0, modifiedAt: 0, mode: 0, uid: 0, gid: 0 })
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
  useFiles.setState({ trees: {}, failed: {}, busy: {}, saved: {} })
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
  assert.equal(two!.path, '/var/log')
  two!.answer({ ok: true, value: { path: '/var/log', entries: [], truncated: false } })
  assert.equal(await second, null)
  one!.answer({ ok: true, value: { path: '/first', entries: [], truncated: false } })
  assert.equal(await first, null)
  assert.equal(tree().root, '/var/log')
})

test('..과 ./와 이름은 지금 보는 위치에서 풀고, ~는 로그인 폴더, 빈칸만 치면 아무것도 하지 않는다', async () => {
  await opened()
  const go = async (input: string): Promise<string> => {
    const done = goToPath('s', input)
    await settle()
    const [one] = asked.splice(0)
    one!.answer({ ok: true, value: { path: one!.path, entries: [], truncated: false } })
    await done
    return tree().root
  }
  assert.deepEqual(
    [await go('app'), await go('./src'), await go('..'), await go('../logs'), await go('~'), await go('~/x/'), await go('/etc'), await go('../../..'), await go('a b')],
    ['/h/app', '/h/app/src', '/h/app', '/h/logs', '/h', '/h/x', '/etc', '/', '/a b']
  )
  assert.equal(await goToPath('s', '   '), null)
  assert.equal(asked.length, 0)
})

test('위로 가면 떠난 폴더를 고르고 펼친 것은 그대로 둔다. /에서는 아무것도 하지 않는다', async () => {
  await opened()
  toggleFolder('s', '/h/a')
  await answer('/h/a', ['deep'])
  const up = goUp('s')
  await settle()
  await answer('/', ['h', 'etc'])
  await up
  assert.deepEqual([tree().root, tree().selected, tree().reveal, tree().expanded], ['/', '/h', '/h', { '/h/a': true }])
  assert.equal(await goUp('s'), null)
  assert.equal(asked.length, 0)
})

const last = (expanded: string[], root = '/h/w'): TreeLayout => ({ root, expanded, selected: `${root}/a` })
/** 약속을 그대로 돌려주면 await가 끝까지 기다려서 담아 준다 */
const restored = async (layout: TreeLayout): Promise<{ done: Promise<void> }> => {
  asked.length = 0
  useFiles.setState({ trees: {}, failed: {}, busy: {}, saved: {} })
  restoreTrees({ s: layout })
  const done = openTree('s')
  await settle()
  return { done }
}

test('되살리기: 보던 위치부터 위에서 아래로 몇 개씩 읽고, 없어진 폴더는 말없이 뺀다. 접어 둔 부모 아래의 것은 기억한다', async () => {
  const layout = last(['/h/w/a', '/h/w/a/in', '/h/w/b', '/h/w/c', '/h/w/d', '/h/w/e', '/h/w/gone', '/h/w/closed/kept'])
  const { done } = await restored(layout)
  assert.deepEqual(treeLayouts(useFiles.getState())['s'], layout)
  assert.deepEqual(asked.map((a) => a.path), ['/h/w'])
  await answer('/h/w', ['a', 'b', 'c', 'd', 'e', 'closed'])
  assert.deepEqual(asked.map((a) => a.path), ['/h/w/a', '/h/w/b', '/h/w/c', '/h/w/d'])
  await answer('/h/w/b', [])
  assert.deepEqual(asked.map((a) => a.path), ['/h/w/a', '/h/w/c', '/h/w/d', '/h/w/e'])
  // 목록에는 있었는데 읽을 때는 없다
  asked.splice(asked.findIndex((a) => a.path === '/h/w/c'), 1)[0]!.answer({ ok: false, code: 'not-found', message: '없는 폴더예요' })
  asked.splice(asked.findIndex((a) => a.path === '/h/w/d'), 1)[0]!.answer({ ok: false, code: 'permission', message: '권한이 없어서 볼 수 없어요' })
  await settle()
  await answer('/h/w/a', ['in'])
  await answer('/h/w/e', [])
  await answer('/h/w/a/in', [])
  await settle()
  await done
  assert.deepEqual(Object.keys(tree().expanded).sort(), ['/h/w/a', '/h/w/a/in', '/h/w/b', '/h/w/closed/kept', '/h/w/d', '/h/w/e'])
  assert.equal(tree().folders['/h/w/d']!.error, '권한이 없어서 볼 수 없어요')
  assert.deepEqual([tree().root, tree().selected, asked.length], ['/h/w', '/h/w/a', 0])
})

test('되살리기: 보던 위치가 없어졌으면 로그인 폴더로 간다', async () => {
  for (const code of ['not-found', 'not-dir']) {
    const { done } = await restored(last(['/h/w/a', '/h/x'], '/h/w'))
    asked.shift()!.answer({ ok: false, code, message: '없어요' })
    await settle()
    await answer('/h', ['x', 'y'])
    await answer('/h/x', [])
    await done
    assert.deepEqual([tree().root, tree().expanded], ['/h', { '/h/x': true }], code)
  }
})

test('되살리기: 연결 실패와 권한 없음은 위치를 버리지 않는다. 로그인 폴더를 못 알아내도 적어 둔 것이 남는다', async () => {
  for (const code of ['failed', 'permission']) {
    const { done } = await restored(last(['/h/w/a']))
    asked.shift()!.answer({ ok: false, code, message: '못 읽었어요' })
    await done
    assert.deepEqual([tree().root, treeLayouts(useFiles.getState())['s']!.expanded, asked.length], ['/h/w', ['/h/w/a'], 0], code)
  }
  home = { ok: false, code: 'failed', message: '폴더를 읽지 못했어요' }
  await (await restored(last(['/h/w/a']))).done
  assert.deepEqual(treeLayouts(useFiles.getState())['s'], last(['/h/w/a']))
  home = { ok: true, value: '/h' }
  retryTree('s')
  await settle()
  assert.deepEqual(asked.map((a) => a.path), ['/h/w'])
})

test('읽다가 연결이 끊기면 남은 폴더를 읽지 않는다. 되살릴 때도 새로고침도', async () => {
  const many = Array.from({ length: 200 }, (_, i) => `f${i}`)
  const layout = last(many.map((n) => `/h/w/${n}`))
  const { done } = await restored(layout)
  await answer('/h/w', many)
  const cut = async (): Promise<void> => {
    for (const one of asked.splice(0)) one.answer({ ok: false, code: 'failed', message: '폴더를 읽지 못했어요' })
    await settle()
    await settle()
  }
  assert.equal(asked.length, 4)
  await cut()
  await done
  assert.equal(asked.length, 0)
  // 펼친 것은 그대로 두고 까닭을 적는다. 다시 불러도 스스로 읽지 않는다
  assert.equal(treeLayouts(useFiles.getState())['s']!.expanded.length, 200)
  assert.equal(tree().folders['/h/w/f199']!.error, '폴더를 읽지 못했어요')
  await openTree('s')
  assert.equal(asked.length, 0)

  refreshTree('s')
  await settle()
  assert.equal(asked.length, 4)
  await cut()
  assert.equal(asked.length, 0)
})

test('이름의 차례: 숫자는 수로, 대소문자는 가리지 않고, 한글이 먼저. 같은 자리는 늘 같은 차례', () => {
  const want = ['가', '나2', '나10', 'A', 'a', 'b', 'file01', 'file1', 'file2', 'file10']
  for (let turn = 0; turn < want.length; turn++) assert.deepEqual([...want.slice(turn), ...want.slice(0, turn)].reverse().sort(compareNames), want)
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

test('되살리는 중에 로그인 정보가 바뀌면 적어 둔 것을 버리고, 새 트리는 평소처럼 읽는다', async () => {
  const server = { id: 's', name: 'n', host: 'h', port: 22, user: 'u', auth: { kind: 'agent' } } as unknown as Server
  useData.setState({ loaded: true, servers: [server] })
  await restored(last(['/h/w/a']))
  useData.setState({ servers: [{ ...server, port: 23 }] })
  assert.deepEqual(treeLayouts(useFiles.getState()), {})
  asked.length = 0
  void openTree('s')
  await settle()
  assert.deepEqual(asked.map((a) => a.path), ['/h'])
  useData.setState({ servers: [] })
  restoreTrees({ s: last([]) })
  useData.setState({ servers: [server] })
  useData.setState({ servers: [] })
  assert.deepEqual(treeLayouts(useFiles.getState()), {}, '지운 서버의 것')
})

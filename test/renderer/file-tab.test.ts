// 파일 탭: 다시 열기, 상한, 늦게 온 답, 닫으면 버리기, 되살리기. 화면의 상태를 그대로 쓰고 api만 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { OpenedFile, RestoredScreen, Result, Server } from '../../src/shared/models'

const restored: RestoredScreen = { after: 'restart', view: 'back', servers: { back: { tabs: ['file:/srv/a', 'file:../x'], active: 'file:/srv/a' } }, terminals: {}, suspect: [] }
const reads: { path: string; answer: (result: Result<OpenedFile>) => void }[] = []
const dropped: string[] = []
const saved: unknown[] = []
Object.assign(globalThis, {
  practiceFiles: {
    read: (_id: string, path: string) => new Promise((answer) => reads.push({ path, answer: answer as (result: Result<OpenedFile>) => void })),
    drop: async (id: string, path: string) => void dropped.push(`${id} ${path}`)
  },
  practiceScreen: { restore: async () => restored, save: async (layout: unknown) => void saved.push(layout) }
})
const api = `export const api = { files: globalThis.practiceFiles, screen: globalThis.practiceScreen, groups: {} }; export const terminalSupport = null; export const features = { files: true, editor: true }`
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

interface Tab {
  id: string
  kind: string
  path?: string
}
interface Store<T> {
  getState(): T
  setState(next: Partial<T>): void
}
interface Ui {
  useUi: Store<{ tabs: Record<string, { tabs: Tab[]; activeId: string }> }>
  openFile(serverId: string, path: string): boolean
  closeTab(serverId: string, tabId: string): void
  restoreScreen(): Promise<void>
}
interface Docs {
  useDocs: Store<{ docs: Record<string, { loading: boolean; file?: OpenedFile; error?: string }> }>
  loadDoc(serverId: string, path: string): Promise<void>
  docKey(serverId: string, path: string): string
}
// 화면 소스는 node 쪽 타입 검사에 들어오면 안 되어서 경로를 값으로 넘겨 가져오고, 쓰는 것만 적는다
const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
const { useUi, openFile, closeTab, restoreScreen } = (await load('stores/ui')) as Ui
const { useDocs, loadDoc, docKey } = (await load('features/editor/store')) as Docs
const { useData } = (await load('stores/data')) as { useData: Store<{ loaded: boolean; servers: Server[] }> }
const { languageOf, ownerText, sizeText, tabNames } = (await load('features/editor/describe')) as {
  languageOf(path: string, firstLine?: string): string
  ownerText(file: { uid?: number; mode: number }): string | undefined
  sizeText(bytes: number): string
  tabNames(paths: string[]): Map<string, string>
}

const file = (text: string): Result<OpenedFile> => ({ ok: true, value: { ticket: 1, size: text.length, mode: 0o100644, bom: false, eol: 'lf', content: { kind: 'whole', text } } })
const tabs = (id: string): string[] => useUi.getState().tabs[id]!.tabs.map((t) => t.id)
const docOf = (id: string, path: string) => useDocs.getState().docs[docKey(id, path)]

test('되살린 파일 탭은 경로만 갖고, 아직 읽지 않는다', async () => {
  await restoreScreen()
  assert.deepEqual(tabs('back'), ['overview', 'file:/srv/a'])
  assert.equal(useUi.getState().tabs['back']!.activeId, 'file:/srv/a')
  assert.equal(reads.length, 0)
})

test('같은 파일은 그 탭으로 가고, 상한을 넘으면 열지 않는다', () => {
  assert.ok(openFile('s', '/a'))
  assert.ok(openFile('s', '/b'))
  assert.ok(openFile('s', '/a'))
  assert.deepEqual(tabs('s'), ['overview', 'file:/a', 'file:/b'])
  assert.equal(useUi.getState().tabs['s']!.activeId, 'file:/a')
  let opened = 2
  while (openFile('s', `/f${opened}`)) opened++
  assert.equal(opened, 20)
  assert.ok(openFile('s', '/b'), '이미 연 것은 상한이 차도 간다')
})

test('닫으면 내용을 버리고 main에 알린다. 닫은 뒤에 온 답은 버린다', async () => {
  const reading = loadDoc('s', '/a')
  assert.equal(docOf('s', '/a')!.loading, true)
  await loadDoc('s', '/a')
  assert.equal(reads.length, 1, '읽는 중에 또 묻지 않는다')
  closeTab('s', 'file:/a')
  assert.deepEqual(dropped, ['s /a'])
  reads.shift()!.answer(file('늦게'))
  await reading
  assert.equal(docOf('s', '/a'), undefined)
})

test('실패는 글을 남기고, 다시 읽으면 바뀐다', async () => {
  const first = loadDoc('s', '/b')
  reads.shift()!.answer({ ok: false, code: 'permission', message: '권한이 없어서 열 수 없어요' })
  await first
  assert.equal(docOf('s', '/b')!.error, '권한이 없어서 열 수 없어요')
  const second = loadDoc('s', '/b')
  reads.shift()!.answer(file('b'))
  await second
  assert.equal(docOf('s', '/b')!.file!.content.kind, 'whole')
})

test('로그인에 쓰는 것이 바뀌면 읽은 것을 버리고, 이름만 바뀌면 둔다', () => {
  const server = { id: 's', name: 'n', host: 'h', port: 22, user: 'u', auth: { kind: 'agent' } } as unknown as Server
  useData.setState({ loaded: true, servers: [server] })
  useData.setState({ servers: [{ ...server, name: 'renamed' }] })
  assert.ok(docOf('s', '/b'))
  useData.setState({ servers: [{ ...server, user: 'root' }] })
  assert.equal(docOf('s', '/b'), undefined)
})

test('언어, 크기, 소유와 권한, 같은 이름의 탭', () => {
  assert.deepEqual(
    ['/a/docker-compose.yml', '/a/Dockerfile', '/etc/nginx/sites-enabled/default', '/srv/.env.local', '/home/u/.bashrc', '/a/x.conf', '/a/README', '/a/y.json'].map((p) => languageOf(p)),
    ['yaml', 'dockerfile', 'nginx', 'ini', 'shell', 'ini', 'plaintext', 'json']
  )
  assert.deepEqual([languageOf('/a/run', '#!/usr/bin/env bash'), languageOf('/a/run', '#!/usr/bin/python3')], ['shell', 'python'])
  assert.deepEqual([0, 1023, 1024, 48.2 * 1024 * 1024, 1024 * 1024 - 1].map(sizeText), ['0 B', '1023 B', '1.0 KB', '48.2 MB', '1.0 MB'])
  assert.deepEqual([ownerText({ uid: 0, mode: 0o100600 }), ownerText({ uid: 1000, mode: 0o100644 }), ownerText({ mode: 0 })], ['root 소유 · 600', '644', undefined])
  assert.deepEqual([...tabNames(['/a/x/c.yml', '/b/x/c.yml', '/c.yml', '/a/d']).values()], ['c.yml · a/x', 'c.yml · b/x', 'c.yml · /', 'd'])
})

test('nginx 폴더의 규칙은 확장자를 모르거나 .conf일 때만. 뒤의 .bak·.old·.orig는 떼고 본다', () => {
  assert.deepEqual(
    ['/nginx/index.html', '/nginx/README.md', '/nginx/.env', '/nginx/app.js', '/nginx/mime', '/etc/nginx/sites-available/example.com', '/nginx/x.conf.bak', '/a/compose.yml.bak', '/a/a.json.old.orig', '/a/.bak'].map((p) => languageOf(p)),
    ['html', 'markdown', 'ini', 'javascript', 'nginx', 'nginx', 'nginx', 'yaml', 'json', 'plaintext']
  )
})

test('끊겨서 실패한 것은 다시 연결되면 한 번 읽는다. 다른 실패는 그대로 둔다', async () => {
  const to = (status: string): void => useData.setState({ statuses: { r: { kind: status } } } as never)
  const cut = { ok: false, code: 'disconnected', message: '연결이 끊겨서 읽지 못했어요' } as const
  reads.length = 0
  to('connected')
  const broken = loadDoc('r', '/cut')
  const denied = loadDoc('r', '/denied')
  reads.shift()!.answer(cut)
  reads.shift()!.answer({ ok: false, code: 'permission', message: '권한이 없어서 열 수 없어요' })
  await Promise.all([broken, denied])
  to('unreachable')
  assert.equal(reads.length, 0)
  to('connected')
  assert.deepEqual(reads.map((r) => r.path), ['/cut'])
  // 다시 읽은 것이 또 실패해도, 연결이 끊겼다 돌아오기 전에는 되풀이하지 않는다
  reads.shift()!.answer(cut)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reads.length, 0)
  // 실패가 늦게 와서 이미 다시 연결돼 있던 때
  const late = loadDoc('r', '/late')
  to('unreachable')
  to('connected')
  reads.shift()!.answer(cut)
  await late
  // 또 끊겼다 왔으니 앞의 것도 다시 읽었다
  assert.deepEqual(reads.map((r) => r.path), ['/cut', '/late'])
  for (const read of reads.splice(0)) read.answer(file('돌아옴'))
})

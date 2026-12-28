// 끝을 모르게 된 삭제 뒤의 다시 읽기. 화면의 상태를 그대로 쓰고 api와 시계만 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mock, test } from 'node:test'
import type { FileEntry, Server } from '../../src/shared/models'

/** 서버의 /h에 지금 있는 것 */
let there = ['conf', 'old']
const read: string[] = []
const entry = (name: string): FileEntry => ({ name, path: `/h/${name}`, kind: 'dir', size: 0, modifiedAt: 0, mode: 0, uid: 0, gid: 0 })
Object.assign(globalThis, {
  practiceFiles: {
    remove: async () => ({ ok: false, code: 'unknown', message: '삭제가 끝났는지 확인하지 못했어요' }),
    list: async (_id: string, path: string) => (read.push(path), { ok: true, value: { path, entries: path === '/h' ? there.map(entry) : [], truncated: false } })
  }
})
const api = `export const api = { files: globalThis.practiceFiles, groups: {} }; export const terminalSupport = null; export const features = { files: true }`
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

interface Store<T> {
  getState(): T
  setState(next: Partial<T>): void
}
const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
const { useFiles } = (await load('stores/files')) as { useFiles: Store<{ trees: Record<string, unknown> }> }
const { useData } = (await load('stores/data')) as { useData: Store<{ servers: Server[]; statuses: Record<string, unknown> }> }
const { useUi, goHome } = (await load('stores/ui')) as { useUi: Store<{ view: unknown }>; goHome(): void }
const { confirmRemove, useWork } = (await load('features/files/store')) as { confirmRemove(): Promise<void>; useWork: Store<{ deleting: unknown }> }

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
async function pass(ms: number): Promise<string[]> {
  read.length = 0
  mock.timers.tick(ms)
  await settle()
  return [...read]
}

/** old를 지우다 끝을 모르게 됐다. 바로 읽을 때는 아직 남아 있다 */
async function removeUnknown(): Promise<void> {
  there = ['conf', 'old']
  useData.setState({ servers: [{ id: 's' } as Server], statuses: { s: { kind: 'connected' } } })
  useUi.setState({ view: { kind: 'server', serverId: 's' } })
  const folder = (names: string[]) => ({ entries: names.map(entry), loading: false })
  useFiles.setState({ trees: { s: { home: '/h', root: '/h', expanded: { '/h/old': true }, selected: null, folders: { '/h': folder(there), '/h/old': folder([]) } } } })
  useWork.setState({ deleting: { serverId: 's', ticket: 1, items: [{ path: '/h/old', kind: 'dir' }], count: { files: 1, bytes: 1 } } })
  await confirmRemove()
  await settle()
}

test('지운 것이 보이는 동안 2·5·15·30초에 부모 폴더만 읽고, 사라지면 그만둔다', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await removeUnknown()
    assert.deepEqual(await pass(1999), [])
    assert.deepEqual(await pass(1), ['/h'])
    assert.deepEqual(await pass(5000), ['/h'])
    there = ['conf']
    assert.deepEqual(await pass(15_000), ['/h'])
    assert.deepEqual(await pass(100_000), [])

    // 끝내 남아 있으면 네 번에서 그만둔다
    await removeUnknown()
    for (const wait of [2000, 5000, 15_000, 30_000]) assert.deepEqual(await pass(wait), ['/h'])
    assert.deepEqual(await pass(100_000), [])

    // 다른 곳을 보거나 끊긴 동안에는 읽지 않는다
    await removeUnknown()
    goHome()
    assert.deepEqual(await pass(2000), [])
    useUi.setState({ view: { kind: 'server', serverId: 's' } })
    useData.setState({ statuses: { s: { kind: 'unreachable' } } })
    assert.deepEqual(await pass(5000), [])
  } finally {
    mock.timers.reset()
  }
})

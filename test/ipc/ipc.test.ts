import { createOffered } from '../../src/main/importFrom/offered'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCheckService } from '../../src/main/ssh/check/service'
import { createPool } from '../../src/main/ssh/pool/pool'
import { createHandlers, type HandlerDeps } from '../../src/main/ipc/handlers'
import { screenChannels } from '../../src/main/ipc/screenHandlers'
import { fileChannels } from '../../src/main/ipc/fileHandlers'
import { terminalChannels } from '../../src/main/ipc/terminalHandlers'
import { createData } from '../../src/main/store/dataService'
import { testCipher } from '../../src/main/store/testCipher'
import { INVOKE } from '../../src/shared/bridge/bridge'
import { quitChannels } from '../../src/main/quit/channels'
import { monitorChannels, portChannels } from '../../src/main/ipc/monitorHandlers'
import { containerChannels } from '../../src/main/ipc/containerHandlers'
import { createAsks } from '../../src/main/ipc/asks'
import { transferChannels } from '../../src/main/ipc/transferHandlers'
import { tempDir } from '../helpers/temp'

function setup(more: Partial<HandlerDeps> = {}) {
  const dir = tempDir()
  let changes = 0
  const data = createData({ dir, home: tempDir(), cipher: testCipher, report: () => {} })
  const pool = createPool({
    data,
    stepOptions: { log: { record: () => {} }, os: 'mac', home: () => tempDir(), agentSocket: () => undefined },
    enabled: false,
    statusesChanged: () => {},
    infosChanged: () => {},
    dataChanged: () => {}
  })
  const checks = createCheckService({
    data,
    pool,
    os: 'mac',
    home: () => tempDir(),
    agentSocket: () => undefined,
    openExternal: async () => {},
    log: { record: () => {} },
    send: () => {},
    dataChanged: () => {},
    report: () => {}
  })
  const handlers = createHandlers({
    readTailscale: async () => ({ state: 'not-installed' }),
    tailscale: { kind: () => ({ kind: 'none' as const }), open: async () => ({ ok: true, value: undefined }) },
    data,
    checks,
    pool,
    log: { count: async () => 0 },
    offered: createOffered(),
    readSshConfig: async () => ({ ok: false, code: 'not-found', message: '' }),
    pickKeyFile: async () => null,
    takeProblems: () => [],
    openDataFolder: async () => '',
    dataChanged: () => changes++,
    settingsChanged: () => {},
    ...more
  })(1)
  return { dir, data, handlers, changes: () => changes }
}

const good = {
  name: 'web',
  groupId: 'default',
  host: '10.0.0.1',
  port: 22,
  user: 'me',
  auth: { kind: 'agent' },
  source: 'manual'
}

test('모든 채널에 처리하는 곳이 있다', () => {
  const channels = [...Object.keys(setup().handlers), ...Object.keys(terminalChannels({} as never, 1)), ...Object.keys(screenChannels({} as never)), ...Object.keys(fileChannels({} as never, {} as never)), ...Object.keys(transferChannels({} as never, {} as never, async () => null, async () => null)), ...Object.keys(quitChannels({} as never)), ...Object.keys(monitorChannels({} as never, 1)), ...Object.keys(containerChannels({} as never, 1)), ...Object.keys(portChannels(() => undefined, (_id): _id is string => true))]
  assert.deepEqual(channels.sort(), Object.values(INVOKE).sort())
})

test('형식이 다른 값은 거절하고 아무것도 바꾸지 않는다', async () => {
  const { handlers, data, changes } = setup()
  const junk = [undefined, null, 1, 'x', [], {}, { __proto__: null }]
  const bad: [string, unknown[]][] = [
    ...junk.map((value): [string, unknown[]] => [INVOKE.serversSave, [value]]),
    ...junk.map((value): [string, unknown[]] => [INVOKE.keysAdd, [value]]),
    [INVOKE.serversSave, [{ ...good, port: '22' }]],
    [INVOKE.serversSave, [{ ...good, name: 'x'.repeat(5000) }]],
    [INVOKE.serversSave, [{ ...good, auth: { kind: 'root' } }]],
    [INVOKE.serversSave, [{ ...good, source: 'aws' }]],
    [INVOKE.serversSave, [{ ...good, password: 'x'.repeat(2000) }]],
    [INVOKE.serversSave, [Object.create(good)]],
    [INVOKE.serversMove, ['a', 'default', -1]],
    [INVOKE.serversMove, ['a', 'default', '0']],
    [INVOKE.serversRemove, [{ toString: () => 'a' }]],
    [INVOKE.groupsCreate, [42]],
    [INVOKE.groupsRename, ['default', null]],
    [INVOKE.groupsSetCollapsed, ['default', 'yes']],
    [INVOKE.keysInspect, [['~/a']]],
    ...junk.map((value): [string, unknown[]] => [INVOKE.serversUpdate, ['a', value]]),
    ...junk.map((value): [string, unknown[]] => [INVOKE.checkStartEdit, ['a', value]]),
    [INVOKE.serversUpdate, [1, good]],
    [INVOKE.serversUpdate, ['a', good, 7]],
    [INVOKE.serversUpdate, ['a', { ...good, password: 'x'.repeat(2000) }]],
    [INVOKE.checkStartEdit, ['', good]],
    [INVOKE.keysRename, ['a', 42]],
    [INVOKE.keysRename, [null, 'x']],
    [INVOKE.keysRemove, [['a']]]
  ]
  for (const [channel, args] of bad) {
    const result = (await handlers[channel as keyof typeof handlers](...args)) as { code: string }
    assert.equal(result.code, 'invalid-request', `${channel} ${JSON.stringify(args)?.slice(0, 80)}`)
  }
  await handlers[INVOKE.settingsUpdate]('nope')
  await handlers[INVOKE.settingsImportLegacy]({})
  assert.equal(changes(), 0)
  assert.deepEqual(data.servers.list(), [])
})

test('모르는 필드는 버리고 저장한다', async () => {
  const { dir, handlers, changes } = setup()
  const draft = JSON.parse(
    JSON.stringify({ ...good, id: 'mine', hostKey: { fingerprint: 'fake' }, order: 99 }).replace('{', '{"__proto__":{"a":1},')
  )
  const result = (await handlers[INVOKE.serversSave](draft)) as { ok: boolean }
  assert.equal(result.ok, true)
  assert.equal(changes(), 1)
  const [server] = JSON.parse(readFileSync(join(dir, 'servers.json'), 'utf8')).servers
  assert.deepEqual(Object.keys(server).sort(), [
    'auth', 'groupId', 'host', 'id', 'name', 'order', 'port', 'source', 'user', 'viaTailscale'
  ])
  assert.notEqual(server.id, 'mine')
  assert.equal(server.order, 0)
})

test('서버를 지우기 직전에 열린 탭의 세션을 끝낼 틈을 준다. 그것이 실패해도 지운다', async () => {
  const seen: string[] = []
  const { data, handlers } = setup({ beforeServerRemoved: async (id) => (seen.push(`${id}:${Boolean(data.servers.get(id))}`), Promise.reject(new Error('x'))) })
  const group = data.groups.list()[0]!
  const made = await data.servers.save({ name: 'a', groupId: group.id, host: 'h', port: 22, user: 'u', auth: { kind: 'tailscale-ssh' }, source: 'manual' })
  assert.ok(made.ok)
  await handlers[INVOKE.serversRemove](made.value.id)
  assert.deepEqual(seen, [`${made.value.id}:true`])
  assert.equal(data.servers.get(made.value.id), undefined)
})

test('열린 포트의 비밀번호: 모르는 서버, 빈 것, 긴 것, 줄바꿈이 든 것은 넘기지 않는다', () => {
  const got: string[] = []
  const channels = portChannels(() => ({ unlock: (_id: string, password: Buffer) => void got.push(password.toString()) }) as never, (id): id is string => id === 'a')
  const unlock = channels[INVOKE.overviewPortUnlock]
  for (const bad of [['b', 'pw'], ['a', ''], ['a', 'a\nb'], ['a', 'a\0'], ['a', 'x'.repeat(5000)], ['a', 1], [1, 'pw']]) unlock(bad[0], bad[1])
  assert.deepEqual(got, [])
  unlock('a', 'pw')
  assert.deepEqual(got, ['pw'])
})

test('비밀번호를 확인하는 중에 그 창이 새로 읽히면 그만둔다. 다른 창의 것과 끝난 것은 두고', async () => {
  const cancelled: string[] = []
  const asks = createAsks((id) => cancelled.push(id))
  let finish: () => void = () => {}
  await asks.track(1, 'done', () => 'x')
  const waiting = [asks.track(1, 'a', () => new Promise<void>((resolve) => (finish = resolve))), asks.track(2, 'b', () => new Promise<void>(() => {}))]
  asks.closeOwner(1)
  assert.deepEqual(cancelled, ['a'])
  finish()
  await waiting[0]
})

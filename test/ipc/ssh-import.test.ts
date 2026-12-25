// ssh config 가져오기를 화면이 부르는 길: 읽기 → 확인 → 저장. 임시 홈, 127.0.0.1의 연습 서버, 가짜 agent
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createHandlers } from '../../src/main/ipc/handlers'
import { createOffered } from '../../src/main/importFrom/offered'
import { readSshConfig } from '../../src/main/importFrom/sshConfig/read'
import { INVOKE } from '../../src/shared/bridge/bridge'
import type { ImportAuth, SshConfigList } from '../../src/shared/models/importFrom'
import type { Result } from '../../src/shared/models/result'
import type { Server, ServerDraft } from '../../src/shared/models/server'
import { countingAgent } from '../helpers/fake-agent'
import { server, setup, until, WIN, type SetupOptions } from '../helpers/pool'
import { PASSPHRASE, USER } from '../helpers/ssh-auth'
import { makeKey, type KeyFile } from '../helpers/ssh-practice'

const skip = process.platform === 'win32'

async function world(t: TestContext, keys: KeyFile[], options: SetupOptions = {}) {
  const offeredOn: string[] = []
  const ssh = await server(t, {
    publicKeys: keys,
    onAuth: (context) => {
      // 서버에 내민 공개키를 적어 둔다
      if (context.method === 'publickey') offeredOn.push(context.key.data.toString('base64'))
      return false
    }
  })
  const offered = createOffered()
  const s = setup(t, [ssh.port], { offered, ...options })
  const dotSsh = join(s.home, '.ssh')
  mkdirSync(dotSsh, { recursive: true })
  const config = (...blocks: string[][]): void =>
    writeFileSync(
      join(dotSsh, 'config'),
      blocks.map(([alias, ...lines]) => [`Host ${alias}`, 'HostName 127.0.0.1', `Port ${ssh.port}`, `User ${USER}`, ...lines].join('\n  ')).join('\n') + '\n',
      { mode: 0o600 }
    )
  const handlers = createHandlers({
    data: s.data,
    checks: s.checks,
    pool: s.pool,
    log: { count: async () => 0 },
    offered,
    readSshConfig: () => readSshConfig({ home: s.home, env: {}, localUser: 'me' }),
    pickKeyFile: async () => null,
    takeProblems: () => [],
    openDataFolder: async () => '',
    dataChanged: () => {},
    settingsChanged: () => {}
  })
  const call = <T>(channel: string, owner: number, ...args: unknown[]): Promise<T> =>
    Promise.resolve((handlers(owner) as Record<string, (...a: unknown[]) => unknown>)[channel]!(...args)) as Promise<T>
  const read = async (owner = WIN): Promise<SshConfigList> => {
    const result = await call<Result<SshConfigList>>(INVOKE.importSshConfig, owner, '/etc/passwd')
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  /** 화면이 하는 것처럼 목록의 인증을 초안에 옮긴다 */
  const draft = (name: string, auth: ImportAuth): ServerDraft =>
    s.draft(ssh.port, { name, source: 'ssh-config' }, auth.kind === 'key' ? { kind: 'key-path', path: auth.path } : auth.kind === 'agent' ? auth : { kind: 'password', saved: false })
  const start = async (value: ServerDraft, owner = WIN) => call<Result<string>>(INVOKE.checkStart, owner, value)
  const begin = async (value: ServerDraft): Promise<string> => {
    const result = await start(value)
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  const save = async (value: ServerDraft, id?: string): Promise<Server> => {
    const result = await call<Result<Server>>(INVOKE.serversSave, WIN, value, id)
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  const last = (id: string) => s.events.findLast((c) => c.id === id)
  const reach = (id: string, result: string) => until(() => last(id)?.result === result, `${result}, 지금 ${JSON.stringify(last(id)?.steps)}`, 15_000)
  const keyIn = (name: string, key: KeyFile, passphrase = ''): void => {
    const path = join(dotSsh, name)
    copyFileSync(key.path, path)
    if (passphrase) execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', passphrase, '-f', path])
    chmodSync(path, 0o600)
    copyFileSync(`${key.path}.pub`, `${path}.pub`)
  }
  return { s, ssh, offeredOn, config, call, read, draft, start, begin, save, last, reach, keyIn, dotSsh }
}

test('읽고 확인하고 저장한다. 다른 창과 다시 읽은 뒤 사라진 경로는 거절한다', { skip }, async (t) => {
  const key = makeKey()
  const w = await world(t, [key])
  w.keyIn('box', key)
  w.config(['web', 'IdentityFile ~/.ssh/box'], ['behind', 'ProxyJump web'])
  const { hosts } = await w.read()
  assert.deepEqual(hosts.map((h) => [h.alias, h.blocked?.reason]), [['web', undefined], ['behind', 'jump']])
  const value = w.draft('web', hosts[0]!.auth)

  const other = await w.start(value, WIN + 1)
  assert.equal(!other.ok && other.code, 'not-offered')

  const id = await w.begin(value)
  await w.reach(id, 'ok')
  const saved = await w.save(value, id)
  assert.equal(saved.auth.kind, 'key')
  await w.s.is(saved.id, 'connected')

  w.config(['web', 'IdentityFile ~/.ssh/gone'])
  await w.read()
  const stale = await w.start(value)
  assert.equal(!stale.ok && stale.code, 'not-offered')
})

test('읽지 못하면 이유를 돌려주고, 안 보이는 글자가 든 서버는 추가할 수 없다', { skip }, async (t) => {
  const w = await world(t, [makeKey()])
  const missing = await w.call<Result<SshConfigList>>(INVOKE.importSshConfig, WIN)
  assert.equal(!missing.ok && missing.code, 'not-found')
  w.config(['we‮b', 'PreferredAuthentications password'])
  const [host] = (await w.read()).hosts
  assert.deepEqual([host!.alias, host!.blocked?.reason], ['web', 'invalid'])
  chmodSync(join(w.dotSsh, 'config'), 0o622)
  const unsafe = await w.call<Result<SshConfigList>>(INVOKE.importSshConfig, WIN)
  assert.equal(!unsafe.ok && unsafe.code, 'unsafe')
  rmSync(join(w.dotSsh, 'config'))
})

test('공개키로 고른 agent의 키 하나만 내민다. 저장하고 다시 켜서 저절로 연결해도 그대로', { skip }, async (t) => {
  const [first, chosen] = [makeKey(), makeKey()]
  const agent = await countingAgent(t, [first, chosen])
  const w = await world(t, [first, chosen])
  w.keyIn('pick', chosen)
  rmSync(join(w.dotSsh, 'pick'))
  w.config(['box', `IdentityAgent ${agent.path}`, 'IdentityFile ~/.ssh/pick.pub'])
  const { auth } = (await w.read()).hosts[0]!
  assert.deepEqual(auth, { kind: 'agent', identityAgent: agent.path, publicKey: '~/.ssh/pick.pub' })

  // 공개키를 빼서 "모든 키"로 넓히는 요청은 받지 않는다
  const wide = await w.start(w.draft('wide', { kind: 'agent', identityAgent: agent.path }))
  assert.equal(!wide.ok && wide.code, 'not-offered')

  const value = w.draft('box', auth)
  const id = await w.begin(value)
  await w.reach(id, 'ok')
  const saved = await w.save(value, id)
  assert.deepEqual(saved.auth, auth)
  await w.s.is(saved.id, 'connected')

  // 파일에서 다시 읽은 저장소로 새로 켠다
  const again = setup(t, [w.ssh.port], { offered: createOffered(), dir: w.s.dir, home: w.s.home })
  assert.deepEqual(again.data.servers.list()[0]!.auth, auth)
  w.s.pool.closeAll()
  again.pool.start()
  await again.is(saved.id, 'connected')
  assert.deepEqual([...new Set(w.offeredOn)], [chosen.blob.toString('base64')])
})

test('같은 키를 쓰는 서버는 키 암호를 한 번만 묻는다. 신뢰한 지문을 다시 묻지 않고 이어 간다', { skip }, async (t) => {
  for (const remember of [true, false]) {
    const key = makeKey()
    const w = await world(t, [key])
    w.keyIn('box', key, PASSPHRASE)
    w.config(['a', 'IdentityFile ~/.ssh/box'], ['b', `User ${USER}`, 'IdentityFile ~/.ssh/box'])
    const { hosts } = await w.read()
    const [a, b] = [w.draft('a', hosts[0]!.auth), { ...w.draft('b', hosts[0]!.auth), user: 'other-user' }]
    const [one, two] = [await w.begin(a), await w.begin(b)]
    await w.reach(one, 'needs-secret')
    await w.reach(two, 'needs-secret')
    await w.call(INVOKE.checkAnswer, WIN, one, PASSPHRASE, remember)
    await w.reach(one, 'ok')
    await w.save(a, one)
    await w.reach(two, 'ok')
    await w.save(b, two)
    assert.equal(w.s.data.keys.list().length, 1)
  }
})

test('사용자가 고른 여러 대가 같은 agent면 서명은 한 번에 하나. 거절해도 나머지는 계속한다', { skip }, async (t) => {
  const key = makeKey()
  const agent = await countingAgent(t, [key])
  agent.delayMs = 150
  const w = await world(t, [key], { agentSocket: () => agent.path })
  const values = ['a', 'b', 'c', 'd'].map((name) => ({ ...w.draft(name, { kind: 'agent' }), user: name }))
  agent.mode = 'refuse'
  const refused = await w.begin(values[0]!)
  await until(() => agent.signs === 1, '첫 서명')
  const others = [await w.begin(values[1]!), await w.begin(values[2]!)]
  await w.reach(refused, 'failed')
  agent.mode = 'sign'
  for (const id of others) await w.reach(id, 'ok')
  assert.deepEqual([agent.signs, agent.mostOpen], [3, 1])

  // 답이 없는 서명을 그만두면 다음 차례가 온다
  agent.mode = 'stall'
  const stalled = await w.begin(values[3]!)
  await until(() => agent.signs === 4, '네 번째')
  const next = await w.begin(values[0]!)
  agent.mode = 'sign'
  await w.call(INVOKE.checkCancel, WIN, stalled)
  await w.reach(next, 'ok')
})

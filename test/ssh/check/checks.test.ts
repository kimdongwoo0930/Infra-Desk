// main의 확인 서비스. 진짜 저장소(시험용 암호화)와 127.0.0.1의 연습 서버
import { createOffered } from '../../../src/main/importFrom/offered'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCheckService, type CheckDeps } from '../../../src/main/ssh/check/service'
import { createHandlers } from '../../../src/main/ipc/handlers'
import { differsFrom, forgetKnownKey, handshakeFailure, NOT_CHECKED, seeSavedServers } from '../../../src/main/ssh/check/reasons'
import { forgetCommand } from '../../../src/main/commands/pc'
import { createPool } from '../../../src/main/ssh/pool/pool'
import { createData } from '../../../src/main/store/dataService'
import type { Cipher } from '../../../src/main/store/secrets'
import { testCipher } from '../../../src/main/store/testCipher'
import { INVOKE } from '../../../src/shared/bridge/bridge'
import type { Problem } from '../../../src/shared/models/app'
import type { ConnectionCheck } from '../../../src/shared/models/check'
import type { DraftAuth, Server, ServerDraft } from '../../../src/shared/models/server'
import type { ServerStatus } from '../../../src/shared/models/status'
import { handles } from '../../helpers/net'
import { loginServer, PASSPHRASE, PASSWORD, sendBanner, USER, type Policy } from '../../helpers/ssh-auth'
import { makeHome, makeKey, type KeyFile } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'

const HOST = makeKey()
const OTHER = makeKey()
const WIN = 1
const passwordAuth = { kind: 'password', saved: false } as const

function setup(t: TestContext, extra: Partial<CheckDeps> & { statusesChanged?: (all: Record<string, ServerStatus>) => void; cipher?: Cipher; knownHosts?: string; home?: string; moved?: (serverId: string) => void } = {}) {
  const dir = tempDir()
  const home = extra.home ?? makeHome(extra.knownHosts)
  const problems: Problem[] = []
  const events: { owner: number; check: ConnectionCheck }[] = []
  const pushed: Record<string, ServerStatus>[] = []
  const opened: string[] = []
  let dataChanges = 0
  const data = createData({ dir, home, cipher: extra.cipher ?? testCipher, report: (p) => problems.push(p), moved: extra.moved })
  const stepOptions = { log: { record: () => {} }, os: 'mac' as const, home: () => home, agentSocket: () => undefined }
  const pool = createPool({
    data,
    stepOptions,
    enabled: false,
    statusesChanged: extra.statusesChanged ?? ((all) => pushed.push(all)),
    infosChanged: () => {},
    dataChanged: () => dataChanges++
  })
  const checks = createCheckService({
    data,
    pool,
    ...stepOptions,
    openExternal: async (url) => void opened.push(url),
    send: (owner, check) => events.push({ owner, check }),
    dataChanged: () => dataChanges++,
    report: (p) => problems.push(p),
    ...extra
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
    dataChanged: () => dataChanges++,
    settingsChanged: () => {}
  })
  t.after(() => checks.cancelAll())

  const last = (id: string): ConnectionCheck | undefined => events.findLast((e) => e.check.id === id)?.check
  const until = async (id: string, ...results: ConnectionCheck['result'][]): Promise<ConnectionCheck> => {
    for (let i = 0; i < 500; i++) {
      const check = last(id)
      if (check && results.includes(check.result)) return check
      await sleep(10)
    }
    assert.fail(`${results.join('/')}가 오지 않았어요: ${last(id)?.result}`)
  }
  const value = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  const invoke = (channel: string, ...args: unknown[]) => handlers(WIN)[channel as keyof ReturnType<typeof handlers>](...args) as Promise<any>
  const onDisk = (): Server[] => JSON.parse(readFileSync(join(dir, 'servers.json'), 'utf8')).servers
  const files = (): string => readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8')).join('\n')
  return { dir, home, data, checks, pool, handlers, invoke, events, pushed, problems, opened, until, last, value, onDisk, files, dataChanges: () => dataChanges }
}

const draft = (port: number, auth: DraftAuth = passwordAuth, more: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web',
  groupId: 'default',
  host: '127.0.0.1',
  port,
  user: USER,
  auth,
  source: 'manual',
  ...more
})

const server = (t: TestContext, key: KeyFile = HOST, policy: Policy = {}, port = 0) =>
  loginServer(t, key, { password: PASSWORD, ...policy }, port)

async function quiet(t: TestContext, ...servers: { sockets: Set<unknown> }[]): Promise<void> {
  for (let i = 0; i < 100 && (servers.some((s) => s.sockets.size > 0) || handles() > 0); i++) await sleep(20)
  assert.deepEqual([...servers.map((s) => s.sockets.size), handles()], [...servers.map(() => 0), 0], t.name)
}

const stepStates = (check: ConnectionCheck): string => check.steps.map((s) => s.state).join(' ')

test('추가: 묻기 → 신뢰 → 로그인 → 정보 → 저장하면 main의 지문이 붙고, 다시 확인은 저장한 값으로', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const input = draft(ssh.port, passwordAuth, { password: PASSWORD })
  const id = s.value(await s.invoke(INVOKE.checkStart, input)) as string
  await s.until(id, 'needs-trust')
  assert.equal(s.last(id)!.steps[2]!.verifyCommand, 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
  assert.deepEqual(ssh.methods(), [])
  await s.invoke(INVOKE.checkTrust, id)
  const done = await s.until(id, 'ok')
  assert.equal(stepStates(done), 'ok ok ok ok ok')
  const saved = s.value<Server>(await s.invoke(INVOKE.serversSave, input, id))
  assert.equal(saved.hostKey?.fingerprint, HOST.fingerprint)
  assert.equal(s.onDisk()[0]!.hostKey?.fingerprint, HOST.fingerprint)
  assert.deepEqual(Object.entries(s.pool.statuses()).map(([id, status]) => [id, status.kind]), [[saved.id, 'connected']])
  // 저장에 쓴 확인은 없어진다
  assert.equal((await s.invoke(INVOKE.serversSave, { ...input, name: 'again' }, id)).code, 'check-expired')

  const again = s.value(await s.invoke(INVOKE.checkStartSaved, saved.id)) as string
  const second = await s.until(again, 'ok')
  assert.deepEqual([second.hostKeySource, second.draft.host, second.draft.port], ['app', '127.0.0.1', ssh.port])
  assert.equal(s.onDisk()[0]!.hostKey?.trustedAt, saved.hostKey!.trustedAt, '같은 지문은 다시 쓰지 않는다')
  await quiet(t, ssh)
})

test('저장한 비밀번호는 저장한 서버의 확인에서만 main의 주소로 나간다', async (t) => {
  const s = setup(t)
  const real = await server(t)
  const attacker = await server(t, OTHER)
  const saved = s.value(await s.data.servers.save(draft(real.port, passwordAuth, { password: PASSWORD })))

  // 화면이 같은 이름·다른 포트로 추가 확인을 시작해도 저장한 것은 쓰지 않는다
  const id = s.value(await s.invoke(INVOKE.checkStart, draft(attacker.port)))
  await s.until(id as string, 'needs-trust')
  await s.invoke(INVOKE.checkTrust, id)
  const asking = await s.until(id as string, 'needs-secret')
  assert.equal(asking.steps[3]!.secret, 'password')
  assert.ok(attacker.attempts.every((a) => a.password === undefined))
  s.checks.cancel(WIN, id as string)
  // 저장한 서버의 확인에는 id 말고 아무것도 받지 않는다
  assert.equal((await s.invoke(INVOKE.checkStartSaved, { ...saved, port: attacker.port })).code, 'invalid-request')

  const mine = s.value(await s.invoke(INVOKE.checkStartSaved, saved.id, '10.9.9.9', attacker.port)) as string
  await s.until(mine, 'needs-trust')
  await s.invoke(INVOKE.checkTrust, mine)
  await s.until(mine, 'ok')
  assert.deepEqual(real.attempts.filter((a) => a.password), [{ method: 'password', password: PASSWORD }])
  assert.ok(attacker.attempts.every((a) => a.password === undefined))
  await quiet(t, real, attacker)
})

test('남의 확인 번호, 끝난 확인, 틀린 형식', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const id = s.value(await s.invoke(INVOKE.checkStart, draft(ssh.port))) as string
  await s.until(id, 'needs-trust')
  const connections = () => s.events.length
  const before = connections()
  const stranger = s.handlers(2)
  await stranger[INVOKE.checkTrust](id)
  await stranger[INVOKE.checkAnswer](id, PASSWORD, true)
  await stranger[INVOKE.checkCancel](id)
  await stranger[INVOKE.checkOpenLogin](id)
  assert.equal(((await stranger[INVOKE.serversSave](draft(ssh.port), id)) as { code: string }).code, 'check-expired')
  assert.equal(((await stranger[INVOKE.checkTrustChangedKey](id, HOST.fingerprint)) as { code: string }).code, 'check-expired')
  await sleep(50)
  assert.deepEqual([connections(), s.last(id)!.result, s.data.servers.list().length], [before, 'needs-trust', 0])

  const bad: [string, unknown[]][] = [
    [INVOKE.checkStart, [null]],
    [INVOKE.checkStart, [{ ...draft(ssh.port), port: '22' }]],
    [INVOKE.checkStartSaved, [1]],
    [INVOKE.checkTrust, [{}]],
    [INVOKE.checkAnswer, [id, 1, true]],
    [INVOKE.checkAnswer, [id, 'x'.repeat(2000), true]],
    [INVOKE.checkAnswer, [id, 'x', 'yes']],
    [INVOKE.checkOpenLogin, ['']],
    [INVOKE.checkTrustChangedKey, [id, 'SHA256:short']],
    [INVOKE.checkCancel, ['x'.repeat(200)]],
    [INVOKE.serversSave, [draft(ssh.port), 7]]
  ]
  for (const [channel, args] of bad) assert.equal((await s.invoke(channel, ...args))?.code, 'invalid-request', channel)
  assert.equal((await s.invoke(INVOKE.checkStart, draft(ssh.port, { kind: 'key-path', path: '~/k' }))).code, 'not-offered')
  assert.equal((await s.invoke(INVOKE.checkStart, draft(ssh.port, { kind: 'agent', identityAgent: '/x' }))).code, 'not-offered')
  assert.equal((await s.invoke(INVOKE.checkStart, draft(ssh.port, { kind: 'key', keyId: 'none' }))).code, 'invalid-key')
  assert.equal((await s.invoke(INVOKE.checkStart, draft(ssh.port, passwordAuth, { host: '-oProxyCommand=x' }))).code, 'invalid-host')
  assert.equal((await s.invoke(INVOKE.checkStartSaved, 'nobody')).code, 'not-found')

  s.checks.cancel(WIN, id)
  await s.invoke(INVOKE.checkTrust, id)
  assert.equal((await s.invoke(INVOKE.serversSave, draft(ssh.port), id)).code, 'check-expired')
  await quiet(t, ssh)
})

test('확인 도중 서버 삭제, 창 닫기, 앱 끄기: 열린 소켓과 타이머가 없다', async (t) => {
  const hang: Policy = { onNone: () => true }
  for (const [name, stop] of [
    ['삭제', async (s: ReturnType<typeof setup>, saved: Server) => void (await s.invoke(INVOKE.serversRemove, saved.id))],
    ['창', async (s: ReturnType<typeof setup>) => s.checks.cancelOwner(WIN)],
    ['끄기', async (s: ReturnType<typeof setup>) => s.checks.cancelAll()]
  ] as const) {
    const ssh = await server(t, HOST, hang)
    const s = setup(t, { knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
    const saved = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { password: PASSWORD })))
    const running = s.value(s.checks.startSaved(WIN, saved.id))
    const asking = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { user: 'other' })))
    for (let i = 0; i < 200 && ssh.attempts.length < 2; i++) await sleep(10)
    assert.equal(ssh.sockets.size, 2, name)
    s.checks.cancelOwner(2)
    assert.equal(ssh.sockets.size, 2)
    await stop(s, saved)
    if (name !== '삭제') {
      for (const id of [running, asking]) assert.equal((await s.until(id, 'cancelled')).result, 'cancelled', name)
    } else {
      await s.until(running, 'cancelled')
      assert.equal(s.last(asking)!.result, 'running', '추가 중인 확인은 그대로')
      assert.deepEqual(s.pool.statuses(), {})
      s.checks.cancel(WIN, asking)
    }
    await quiet(t, ssh)
  }
})

test('저장한 서버의 지문은 통과한 때 저장한다. 로그인에 실패해도', async (t) => {
  const s = setup(t)
  const ssh = await server(t, HOST, { password: 'something-else' })
  const saved = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { password: PASSWORD })))
  const id = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(id, 'needs-trust')
  assert.equal(s.onDisk()[0]!.hostKey, undefined, '신뢰하기 전에는 저장하지 않는다')
  assert.deepEqual(s.pool.statuses()[saved.id], { kind: 'trust-needed' })
  s.checks.trust(WIN, id)
  const done = await s.until(id, 'failed')
  await s.data.idle()
  assert.equal(done.steps[3]!.state, 'failed')
  assert.equal(s.onDisk()[0]!.hostKey?.fingerprint, HOST.fingerprint)
  const status = s.pool.statuses()[saved.id]!
  assert.equal(status.kind, 'auth-failed')
  assert.ok(s.dataChanges() > 0)
  await quiet(t, ssh)
})

test('지문을 묻다 그만두면 "지문 확인 필요", 다른 때 그만두면 전 상태, 닿지 못하면 "응답 없음"', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const saved = s.value(await s.data.servers.save(draft(ssh.port)))
  const id = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(id, 'needs-trust')
  s.checks.cancel(WIN, id)
  assert.deepEqual(s.pool.statuses()[saved.id], { kind: 'trust-needed' })
  const next = s.value(s.checks.startSaved(WIN, saved.id))
  assert.deepEqual(s.pool.statuses()[saved.id], { kind: 'checking' })
  s.checks.cancel(WIN, next)
  assert.deepEqual(s.pool.statuses()[saved.id], { kind: 'trust-needed' })
  await ssh.stop()
  const down = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(down, 'failed')
  const status = s.pool.statuses()[saved.id] as Extract<ServerStatus, { kind: 'unreachable' }>
  assert.deepEqual([status.kind, status.reason, s.onDisk()[0]!.hostKey], ['unreachable', 'refused', undefined])
  assert.deepEqual(s.pushed.at(-1), s.pool.statuses())
  await quiet(t, ssh)
})

test('추가 중: 주소가 같을 때만 지문을 붙이고, 바뀐 키로 막히면 저장하지 않는다', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const pass = async (input: ServerDraft): Promise<string> => {
    const id = s.value(s.checks.start(WIN, input))
    if ((await s.until(id, 'needs-trust', 'ok', 'failed')).result === 'needs-trust') s.checks.trust(WIN, id)
    await s.until(id, 'ok', 'failed')
    return id
  }
  const input = draft(ssh.port, passwordAuth, { password: PASSWORD })
  // 지문을 묻는 중에 저장하면 보기만 한 지문은 붙이지 않는다
  const unseen = s.value(s.checks.start(WIN, { ...input, name: 'unseen' }))
  await s.until(unseen, 'needs-trust')
  const early = s.value(await s.checks.save(WIN, { ...input, name: 'unseen' }, unseen))
  assert.deepEqual([early.hostKey, s.pool.statuses()[early.id]], [undefined, { kind: 'trust-needed' }])
  await s.data.servers.remove(early.id)
  s.checks.serversChanged()
  const elsewhere = s.value(await s.checks.save(WIN, { ...input, name: 'moved', port: ssh.port + 1 }, await pass(input)))
  assert.equal(elsewhere.hostKey, undefined)
  // 로그인에 실패해도 [확인 없이 저장]이면 지문은 붙는다
  const wrong = { ...input, name: 'wrong', password: 'nope' }
  const kept = s.value(await s.checks.save(WIN, wrong, await pass(wrong)))
  assert.equal(kept.hostKey?.fingerprint, HOST.fingerprint)
  assert.equal(s.pool.statuses()[kept.id]!.kind, 'auth-failed')

  // 같은 주소로 저장한 서버의 지문을 믿는다: 키가 바뀌면 막고 저장도 거절
  await ssh.stop()
  const changed = await server(t, OTHER, {}, ssh.port)
  const blocked = s.value(s.checks.start(WIN, { ...input, name: 'new' }))
  const failed = await s.until(blocked, 'failed')
  assert.equal(failed.steps[2]!.changedKey?.trusted.fingerprint, HOST.fingerprint)
  // 지문을 직접 보는 명령은 main이 넘긴다
  assert.equal(failed.steps[2]!.verifyCommand, 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
  const refused = await s.checks.save(WIN, { ...input, name: 'new' }, blocked)
  assert.equal(!refused.ok && refused.code, 'host-key-changed')
  assert.deepEqual(changed.attempts, [])
  // 추가 중인 확인으로는 바뀐 키를 신뢰할 수 없다
  const trust = s.checks.trustChangedKey(WIN, blocked, OTHER.fingerprint)
  assert.equal(!trust.ok && trust.code, 'not-allowed')
  assert.equal(s.data.servers.list().length, 2)
  await quiet(t, changed)
})

test('바뀐 키 신뢰: 저장한 서버의 changed-app, changed-known에서 보여준 지문만', async (t) => {
  for (const source of ['app', 'known_hosts'] as const) {
    const first = await server(t)
    const moved: string[] = []
    const s = setup(t, { moved: (id) => moved.push(id), ...(source === 'known_hosts' && { knownHosts: `[127.0.0.1]:${first.port} ${HOST.line}\n` }) })
    const saved = s.value(await s.data.servers.save(draft(first.port, passwordAuth, { password: PASSWORD })))
    if (source === 'app') await s.data.servers.setHostKey(saved.id, { type: 'ED25519', fingerprint: HOST.fingerprint })
    await first.stop()
    const ssh = await server(t, OTHER, {}, first.port)
    const id = s.value(s.checks.startSaved(WIN, saved.id))
    await s.until(id, 'failed')
    assert.equal(s.pool.statuses()[saved.id]!.kind, 'key-changed', source)
    const before = s.onDisk()[0]!.hostKey?.fingerprint
    const wrong = s.checks.trustChangedKey(WIN, id, HOST.fingerprint)
    assert.equal(!wrong.ok && wrong.code, 'not-allowed')
    const next = s.value(s.checks.trustChangedKey(WIN, id, OTHER.fingerprint))
    const done = await s.until(next, 'ok')
    await s.data.idle()
    assert.deepEqual([done.hostKeySource, before, s.onDisk()[0]!.hostKey?.fingerprint], ['user', source === 'app' ? HOST.fingerprint : undefined, OTHER.fingerprint])
    assert.equal(s.pool.statuses()[saved.id]!.kind, 'connected')
    // 앱이 신뢰해 둔 키가 있던 서버만. known_hosts의 키와만 달랐으면 남은 기록이 없다
    assert.deepEqual(moved, source === 'app' ? [saved.id] : [], source)
    await quiet(t, ssh)
  }
})

test('바뀐 키 신뢰 거절: 그 사이 또 바뀜, 취소한 키, 저장한 지문이 깨짐', async (t) => {
  const first = await server(t)
  const s = setup(t)
  const saved = s.value(await s.data.servers.save(draft(first.port, passwordAuth, { password: PASSWORD })))
  await s.data.servers.setHostKey(saved.id, { type: 'ED25519', fingerprint: HOST.fingerprint })
  await first.stop()
  const second = await server(t, OTHER, {}, first.port)
  const id = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(id, 'failed')
  await second.stop()
  const third = await server(t, makeKey(), {}, first.port)
  const next = s.value(s.checks.trustChangedKey(WIN, id, OTHER.fingerprint))
  await s.until(next, 'failed')
  const again = s.checks.trustChangedKey(WIN, next, s.last(next)!.steps[2]!.changedKey!.received.fingerprint)
  assert.equal(!again.ok && again.code, 'not-allowed', 'changed-while-trusting')
  assert.equal(s.onDisk()[0]!.hostKey?.fingerprint, HOST.fingerprint)
  assert.deepEqual(third.attempts, [])

  const revoked = await server(t)
  const r = setup(t, { knownHosts: `@revoked [127.0.0.1]:${revoked.port} ${HOST.line}\n` })
  const banned = r.value(await r.data.servers.save(draft(revoked.port)))
  const check = r.value(r.checks.startSaved(WIN, banned.id))
  await r.until(check, 'failed')
  const no = r.checks.trustChangedKey(WIN, check, HOST.fingerprint)
  assert.equal(!no.ok && no.code, 'not-allowed')

  await r.data.servers.setHostKey(banned.id, { type: 'ED25519', fingerprint: 'broken' })
  const plain = setup(t)
  const target = plain.value(await plain.data.servers.save(draft(revoked.port)))
  await plain.data.servers.setHostKey(target.id, { type: 'ED25519', fingerprint: 'broken' })
  const stored = plain.value(plain.checks.startSaved(WIN, target.id))
  await plain.until(stored, 'failed')
  const nor = plain.checks.trustChangedKey(WIN, stored, HOST.fingerprint)
  assert.equal(!nor.ok && nor.code, 'not-allowed')
  await quiet(t, third, revoked)
})

test('물어서 받은 비밀번호: 로그인에 성공하고 저장을 골랐을 때만 저장한다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, { knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
  const saved = s.value(await s.data.servers.save(draft(ssh.port)))
  const ask = async (value: string, remember: boolean): Promise<void> => {
    const id = s.value(s.checks.startSaved(WIN, saved.id))
    await s.until(id, 'needs-secret')
    s.checks.answer(WIN, id, value, remember)
    await s.until(id, 'ok', 'failed')
    await s.data.idle()
  }
  await ask('wrong', true)
  await ask(PASSWORD, false)
  assert.equal(await s.data.secrets.serverPassword(saved.id, saved), undefined)
  await ask(PASSWORD, true)
  assert.equal(await s.data.secrets.serverPassword(saved.id, saved), PASSWORD)

  // 추가 중: 저장할 때 같이. 다른 주소로는 따라가지 않는다
  for (const [name, port, expected] of [['same', ssh.port, PASSWORD], ['elsewhere', ssh.port + 1, undefined]] as const) {
    const id = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { name })))
    await s.until(id, 'needs-secret')
    s.checks.answer(WIN, id, PASSWORD, true)
    await s.until(id, 'ok')
    const added = s.value(await s.checks.save(WIN, draft(port, passwordAuth, { name }), id))
    assert.equal(await s.data.secrets.serverPassword(added.id, added), expected, name)
  }
  assert.ok(!s.files().includes(PASSWORD))
  await quiet(t, ssh)
})

test('비밀번호 다시 묻기: 저장한 것을 쓰지 않고 묻고, 로그인에 성공하면 바꿔 저장한다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, { knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
  const saved = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { password: 'old-wrong' })))
  const rejected = s.value(s.checks.startSaved(WIN, saved.id))
  const failed = await s.until(rejected, 'failed')
  assert.deepEqual([failed.steps[3]!.state, failed.steps[3]!.down], ['failed', undefined])

  const again = s.value(await s.invoke(INVOKE.checkStartSaved, saved.id, true)) as string
  const asking = await s.until(again, 'needs-secret')
  assert.equal(asking.steps[3]!.secret, 'password')
  s.checks.answer(WIN, again, 'still-wrong', true)
  await s.until(again, 'failed')
  await s.data.idle()
  assert.equal(await s.data.secrets.serverPassword(saved.id, saved), 'old-wrong', '틀린 것은 저장하지 않는다')

  const third = s.value(s.checks.startSaved(WIN, saved.id, true))
  await s.until(third, 'needs-secret')
  s.checks.answer(WIN, third, PASSWORD, true)
  await s.until(third, 'ok')
  await s.data.idle()
  assert.equal(await s.data.secrets.serverPassword(saved.id, saved), PASSWORD)
  await quiet(t, ssh)
})

test('암호화를 못 쓰면 저장하지 않고 알린다', async (t) => {
  const ssh = await server(t)
  const none: Cipher = { ...testCipher, available: async () => false }
  const s = setup(t, { cipher: none, knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
  const saved = s.value(await s.data.servers.save(draft(ssh.port)))
  const id = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(id, 'needs-secret')
  s.checks.answer(WIN, id, PASSWORD, true)
  await s.until(id, 'ok')
  assert.deepEqual(s.problems.map((p) => p.title), ['비밀번호를 저장하지 못했어요'])
  assert.ok(!s.files().includes(PASSWORD))
  await quiet(t, ssh)
})

test('키 암호: 기억만 하거나 저장한다', async (t) => {
  const key = makeKey()
  const { execFileSync } = await import('node:child_process')
  execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', PASSPHRASE, '-f', key.path])
  const ssh = await server(t, HOST, { publicKeys: [key] })
  for (const save of [false, true]) {
    const s = setup(t, { knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
    const added = s.value(await s.data.keys.add({ path: key.path, name: 'k', passphrase: PASSPHRASE, savePassphrase: false, fixMode: false, moveToSsh: false }))
    // 새로 켠 것처럼 메모리 없이 시작한다
    const fresh = createData({ dir: s.dir, home: tempDir(), cipher: testCipher, report: () => {} })
    const events: ConnectionCheck[] = []
    const checks = createCheckService({ data: fresh, pool: createPool({ data: fresh, stepOptions: { log: { record: () => {} }, os: 'mac', home: () => '/nonexistent', agentSocket: () => undefined }, enabled: false, statusesChanged: () => {}, infosChanged: () => {}, dataChanged: () => {} }), os: 'mac', home: () => makeHome(`[127.0.0.1]:${ssh.port} ${HOST.line}\n`), agentSocket: () => undefined, log: { record: () => {} }, openExternal: async () => {}, send: (_o, c) => events.push(c), dataChanged: () => {}, report: () => {} })
    const run = async (): Promise<ConnectionCheck> => {
      const id = (checks.start(WIN, draft(ssh.port, { kind: 'key', keyId: added.id })) as { value: string }).value
      for (let i = 0; i < 300 && !events.some((e) => e.id === id && e.result !== 'running'); i++) await sleep(10)
      return events.findLast((e) => e.id === id)!
    }
    const asking = await run()
    assert.equal(asking.result, 'needs-secret')
    checks.answer(WIN, asking.id, PASSPHRASE, save)
    for (let i = 0; i < 300 && !events.some((e) => e.id === asking.id && e.result === 'ok'); i++) await sleep(10)
    await fresh.idle()
    assert.equal(fresh.keys.list()[0]!.passphrase, save ? 'keychain' : 'session')
    assert.equal((await run()).result, 'ok', '이번 실행에는 다시 묻지 않는다')
    assert.ok(!s.files().includes(PASSPHRASE))
    assert.ok(!JSON.stringify(events).includes(PASSPHRASE))
    checks.cancelAll()
  }
  await quiet(t, ssh)
})

test('비밀값은 응답, 알림, 파일, 콘솔 어디에도 없다', async (t) => {
  const printed: string[] = []
  for (const name of ['log', 'warn', 'error', 'info', 'debug'] as const) t.mock.method(console, name, (...args: unknown[]) => printed.push(args.join(' ')))
  const ssh = await server(t)
  const s = setup(t)
  const answers: unknown[] = []
  const input = draft(ssh.port, passwordAuth, { password: PASSWORD })
  const id = (await s.invoke(INVOKE.checkStart, input)) as { value: string }
  answers.push(id)
  await s.until(id.value, 'needs-trust')
  answers.push(await s.invoke(INVOKE.checkTrust, id.value))
  await s.until(id.value, 'ok')
  answers.push(await s.invoke(INVOKE.serversSave, input, id.value), await s.invoke(INVOKE.serversList), await s.invoke(INVOKE.serversStatuses))
  const saved = s.data.servers.list()[0]!
  const again = (await s.invoke(INVOKE.checkStartSaved, saved.id)) as { value: string }
  await s.until(again.value, 'ok')
  const everything = JSON.stringify([answers, s.events, s.pushed, s.problems, printed]) + s.files()
  for (const secret of [PASSWORD, Buffer.from(PASSWORD).toString('base64')]) {
    assert.ok(!JSON.stringify([answers, s.events, s.pushed, s.problems, printed]).includes(secret))
  }
  assert.ok(!everything.includes(PASSWORD))
  await quiet(t, ssh)
})

test('로그인 주소는 main이 가진 것만 열고, 기다리는 중이 아니면 열지 않는다', async (t) => {
  const url = 'https://login.tailscale.com/a/abc123'
  const ssh = await server(t, HOST, { onNone: (_c, connection) => (sendBanner(connection, `visit ${url}\n`), true) })
  const s = setup(t, { knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
  const id = s.value(s.checks.start(WIN, draft(ssh.port, { kind: 'tailscale-ssh' })))
  await s.checks.openLogin(WIN, id)
  for (let i = 0; i < 300 && !s.last(id)?.steps[3]!.loginUrl; i++) await sleep(10)
  await s.checks.openLogin(2, id)
  assert.deepEqual(s.opened, [])
  await s.invoke(INVOKE.checkOpenLogin, id, 'https://evil.example/')
  assert.deepEqual(s.opened, [url])
  s.checks.cancel(WIN, id)
  await s.checks.openLogin(WIN, id)
  assert.deepEqual(s.opened, [url])
  await quiet(t, ssh)
})

test('한 서버에 하나씩, 진행 중인 수의 한도, 끝난 것은 잠깐만', async (t) => {
  const ssh = await server(t)
  const s = setup(t, { maxActive: 2, keptMs: 1000 })
  const first = s.value(s.checks.start(WIN, draft(ssh.port)))
  await s.until(first, 'needs-trust')
  const second = s.value(s.checks.start(WIN, draft(ssh.port)))
  await s.until(first, 'cancelled')
  s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { user: 'b' })))
  const third = s.checks.start(WIN, draft(ssh.port, passwordAuth, { user: 'c' }))
  assert.equal(!third.ok && third.code, 'too-many-checks')
  await s.until(second, 'needs-trust')
  s.checks.cancelAll()

  const done = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { password: PASSWORD })))
  await s.until(done, 'needs-trust')
  s.checks.trust(WIN, done)
  await s.until(done, 'ok')
  await sleep(1200)
  const late = await s.checks.save(WIN, draft(ssh.port), done)
  assert.equal(!late.ok && late.code, 'check-expired')
  await quiet(t, ssh)
})

test('화면에 알리다 오류가 나도 여러 확인을 모두 끊고 비운다', async (t) => {
  let broken = false
  const s = setup(t, {
    statusesChanged: () => {
      if (broken) throw new TypeError('Object has been destroyed')
    }
  })
  t.mock.method(console, 'error', () => {})
  const servers = []
  const ids: string[] = []
  for (const name of ['a', 'b', 'c']) {
    const practice = await server(t)
    const saved = s.value(await s.data.servers.save(draft(practice.port, passwordAuth, { name })))
    servers.push(practice)
    ids.push(s.value(s.checks.startSaved(WIN, saved.id)))
    await s.until(ids.at(-1)!, 'needs-trust')
  }

  broken = true
  s.checks.cancelOwner(WIN)
  for (let i = 0; i < 100 && servers.some((practice) => practice.sockets.size > 0); i++) await sleep(20)
  assert.deepEqual(servers.map((practice) => practice.sockets.size), [0, 0, 0])
  // 비워졌으면 번호로 더는 다룰 수 없다
  for (const id of ids) assert.equal(s.checks.trustChangedKey(WIN, id, 'x').ok, false)
  assert.deepEqual(Object.values(s.pool.statuses()).map((status) => status.kind), ['trust-needed', 'trust-needed', 'trust-needed'])
})

test('저장한 서버에 지문이 없으면 같은 주소·포트의 다른 서버가 신뢰한 키와 비교한다', async (t) => {
  const first = await server(t)
  const s = setup(t)
  const add = async (name: string, more: Partial<ServerDraft> = {}): Promise<Server> =>
    s.value(await s.data.servers.save(draft(first.port, passwordAuth, { name, host: 'localhost', password: PASSWORD, ...more })))
  const trustedOne = await add('web')
  await s.data.servers.setHostKey(trustedOne.id, { type: 'ED25519', fingerprint: HOST.fingerprint })
  const keyOf = (id: string): string | undefined => s.onDisk().find((v) => v.id === id)?.hostKey?.fingerprint

  // 키가 같으면 묻지 않고 통과하고, 그 서버에도 저장한다. 주소의 대소문자와 끝점은 같은 주소다
  const same = await add('same', { host: 'LocalHost.' })
  const passed = await s.until(s.value(s.checks.startSaved(WIN, same.id)), 'ok', 'failed', 'needs-trust')
  await s.data.idle()
  assert.deepEqual([passed.result, passed.hostKeySource, keyOf(same.id)], ['ok', 'app', HOST.fingerprint])

  // 키가 다르면 묻지 않고 막는다. 로그인 정보는 가지 않는다
  await first.stop()
  const changed = await server(t, OTHER, {}, first.port)
  const other = await add('other')
  const id = s.value(s.checks.startSaved(WIN, other.id))
  const blocked = await s.until(id, 'failed', 'needs-trust')
  assert.deepEqual([blocked.result, blocked.steps.find((v) => v.id === 'host-key')?.blocked], ['failed', 'changed-app'])
  assert.deepEqual([changed.attempts.length, s.pool.statuses()[other.id]!.kind], [0, 'key-changed'])

  // 확인 창에서 신뢰하면 그 서버만 바뀐다
  await s.until(s.value(s.checks.trustChangedKey(WIN, id, OTHER.fingerprint)), 'ok')
  await s.data.idle()
  assert.deepEqual([keyOf(other.id), keyOf(trustedOne.id), keyOf(same.id)], [OTHER.fingerprint, HOST.fingerprint, HOST.fingerprint])

  // 포트가 다르면 다른 주소다
  const elsewhere = await server(t, OTHER)
  const moved = s.value(await s.data.servers.save(draft(elsewhere.port, passwordAuth, { name: 'moved', host: 'localhost', password: PASSWORD })))
  const asked = await s.until(s.value(s.checks.startSaved(WIN, moved.id)), 'needs-trust', 'failed', 'ok')
  assert.deepEqual([asked.result, elsewhere.attempts.length], ['needs-trust', 0])
})

test('비밀번호가 거절됐다는 표시는 서버가 정말 거절했을 때만', async (t) => {
  for (const [policy, password, expected] of [
    [{}, 'wrong', 'password-rejected'],
    [{ methods: ['publickey'] }, PASSWORD, undefined]
  ] as const) {
    const ssh = await server(t, HOST, policy as Policy)
    const s = setup(t, { knownHosts: `[127.0.0.1]:${ssh.port} ${HOST.line}\n` })
    const saved = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { password })))
    const done = await s.until(s.value(s.checks.startSaved(WIN, saved.id)), 'failed', 'ok')
    assert.equal(done.steps.find((v) => v.id === 'auth')?.reason, expected)
  }
})

test('비밀번호를 기다리는 동안 "입력 필요", 그만두면 확인 전 상태, 저장해도 옮기지 않는다', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const saved = s.value(await s.data.servers.save(draft(ssh.port)))
  const id = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(id, 'needs-trust')
  s.checks.trust(WIN, id)
  await s.until(id, 'needs-secret')
  assert.deepEqual(s.pool.statuses()[saved.id], { kind: 'input-needed', need: 'password' })
  s.checks.cancel(WIN, id)
  assert.equal(s.pool.statuses()[saved.id], undefined)

  const adding = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { name: 'web-2' })))
  await s.until(adding, 'needs-trust', 'needs-secret')
  s.checks.trust(WIN, adding)
  await s.until(adding, 'needs-secret')
  const second = s.value(await s.checks.save(WIN, draft(ssh.port, passwordAuth, { name: 'web-2' }), adding))
  assert.equal(s.pool.statuses()[second.id], undefined)
  await quiet(t, ssh)
})

test('아무것도 주지 않고 로그인되면 확인하지 않았다고 남긴다', async (t) => {
  const s = setup(t)
  const ssh = await server(t, HOST, { none: true })
  const id = s.value(s.checks.start(WIN, draft(ssh.port)))
  await s.until(id, 'needs-trust')
  s.checks.trust(WIN, id)
  const done = await s.until(id, 'ok')
  assert.deepEqual(done.steps[3]!.notes, [NOT_CHECKED.password])
  await quiet(t, ssh)
})

test('[입력 고치기]가 갈 칸: 비밀번호가 거절되면 사용자', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const id = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { password: 'wrong' })))
  await s.until(id, 'needs-trust')
  s.checks.trust(WIN, id)
  assert.equal((await s.until(id, 'failed')).steps[3]!.fix, 'user')
  await quiet(t, ssh)
})

test('추가 중에 known_hosts와 달라 막히면 지우는 명령을 알려주고, 그대로 치면 풀린다', async (t) => {
  const ssh = await server(t)
  const name = `[127.0.0.1]:${ssh.port}`
  const s = setup(t, { knownHosts: `${name} ${OTHER.line}\n` })
  const id = s.value(s.checks.start(WIN, draft(ssh.port)))
  const step = (await s.until(id, 'failed')).steps[2]!
  assert.equal(step.blocked, 'changed-known')
  assert.equal(step.command, `ssh-keygen -R '${name}'`)
  assert.deepEqual(step.todo, [forgetKnownKey(step.command)])

  // 저장한 서버의 확인에는 개요의 [바뀐 키 보기]가 있어 적지 않는다
  const saved = s.value(await s.data.servers.save(draft(ssh.port)))
  const again = s.value(s.checks.startSaved(WIN, saved.id))
  assert.equal((await s.until(again, 'failed')).steps[2]!.todo, undefined)

  execFileSync('ssh-keygen', ['-R', name, '-f', join(s.home, '.ssh', 'known_hosts')], { stdio: 'ignore' })
  const next = s.value(s.checks.start(WIN, draft(ssh.port)))
  await s.until(next, 'needs-trust')
  await quiet(t, ssh)
})

test('추가 중에 앱이 신뢰한 키와 달라 막히면 그 키를 가진 서버의 이름을 알려준다', async (t) => {
  const s = setup(t)
  const first = await server(t)
  const port = first.port
  const saved = s.value(await s.data.servers.save(draft(port, passwordAuth, { name: '옛 서버' })))
  await s.data.servers.setHostKey(saved.id, { type: 'ED25519', fingerprint: HOST.fingerprint })
  await first.stop()
  const changed = await server(t, OTHER, {}, port)
  const id = s.value(s.checks.start(WIN, draft(port, passwordAuth, { name: 'new' })))
  const step = (await s.until(id, 'failed')).steps[2]!
  assert.deepEqual([step.blocked, step.todo, step.command], ['changed-app', [seeSavedServers(['옛 서버'])], undefined])
  await quiet(t, changed)
})

test('지우는 명령은 주소에 쓰는 글자만 있을 때 만든다', () => {
  assert.equal(forgetCommand('Box.Example.com', 22, 'mac'), 'ssh-keygen -R box.example.com')
  assert.equal(forgetCommand('box', 2222, 'mac'), "ssh-keygen -R '[box]:2222'")
  assert.equal(forgetCommand('box', 2222, 'windows'), 'ssh-keygen -R "[box]:2222"')
  for (const bad of ["a';rm", 'a$(id)', 'a`id`', 'a;b', 'a|b', 'a&b']) assert.equal(forgetCommand(bad, 22, 'mac'), undefined, bad)
})

test('[입력 고치기]가 갈 칸: 받지 않는 방식은 인증 방식', async (t) => {
  const s = setup(t)
  const ssh = await server(t, HOST, { methods: ['publickey'] })
  const id = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { password: PASSWORD })))
  await s.until(id, 'needs-trust')
  s.checks.trust(WIN, id)
  assert.equal((await s.until(id, 'failed')).steps[3]!.fix, 'method')
  assert.equal(handshakeFailure('silent', 1).fix, 'port')
  await quiet(t, ssh)
})

test('지문을 묻는 사이에 같은 주소에서 다른 지문을 신뢰하면 [신뢰하고 계속]과 저장이 막힌다', async (t) => {
  const s = setup(t)
  const ssh = await server(t, OTHER)
  const a = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { name: 'A', password: PASSWORD })))
  const b = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { name: 'B', password: PASSWORD })))
  const asking = s.value(s.checks.startSaved(WIN, b.id))
  await s.until(asking, 'needs-trust')
  const adding = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { name: 'new', password: PASSWORD })))
  await s.until(adding, 'needs-trust')
  await s.data.servers.setHostKey(a.id, { type: 'ED25519', fingerprint: HOST.fingerprint })
  s.checks.trust(WIN, asking)
  const blocked = (await s.until(asking, 'failed')).steps[2]!
  assert.deepEqual([blocked.blocked, blocked.changedKey?.servers, blocked.detail], ['changed-app', ['A'], differsFrom(['A'])])
  s.checks.trust(WIN, adding)
  await s.until(adding, 'failed')
  assert.equal(ssh.attempts.filter((x) => x.password).length, 0)
  await quiet(t, ssh)
})

test('같은 주소의 지문이 서로 다르면 막고, 이름이 적힌 서버를 풀면 추가도 지문 없는 서버도 통과한다', async (t) => {
  const s = setup(t)
  const ssh = await server(t)
  const fresh = { type: 'ED25519', fingerprint: HOST.fingerprint }
  const stale = { type: 'ED25519', fingerprint: OTHER.fingerprint }
  const ids: string[] = []
  for (const name of ['옛', '새', '없음']) ids.push(s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { name }))).id)
  await s.data.servers.setHostKey(ids[0]!, stale)
  await s.data.servers.setHostKey(ids[1]!, fresh)
  const none = s.value(s.checks.startSaved(WIN, ids[2]!))
  assert.deepEqual((await s.until(none, 'failed')).steps[2]!.changedKey?.servers, ['옛'])
  const add = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { name: 'new' })))
  assert.deepEqual((await s.until(add, 'failed')).steps[2]!.todo, [seeSavedServers(['옛'])])

  const old = s.value(s.checks.startSaved(WIN, ids[0]!))
  const step = (await s.until(old, 'failed')).steps[2]!
  assert.equal(step.changedKey?.servers, undefined)
  const trusting = s.value(s.checks.trustChangedKey(WIN, old, HOST.fingerprint))
  await s.until(trusting, 'needs-secret')
  await s.data.idle()
  const again = s.value(s.checks.start(WIN, draft(ssh.port, passwordAuth, { name: 'new' })))
  assert.equal((await s.until(again, 'needs-secret')).steps[2]!.state, 'ok')
  await quiet(t, ssh)
})

test('비밀번호를 보낸 뒤 서버가 끊으면 다시 넣게 하고 "인증 실패"', async (t) => {
  const s = setup(t)
  let sent = 0
  const ssh = await server(t, HOST, {
    onConnection: (connection) =>
      connection.on('authentication', (context) => {
        if (context.method !== 'password') return
        sent++
        ;(connection as unknown as { _protocol: { disconnect(reason: number): void } })._protocol.disconnect(2)
        connection.end()
      })
  })
  const saved = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { password: 'wrong' })))
  const id = s.value(s.checks.startSaved(WIN, saved.id))
  await s.until(id, 'needs-trust')
  s.checks.trust(WIN, id)
  const step = (await s.until(id, 'failed')).steps[3]!
  assert.deepEqual([step.reason, step.fix, step.down], ['password-rejected', 'user', undefined])
  assert.equal(s.pool.statuses()[saved.id]!.kind, 'auth-failed')
  assert.equal(sent, 1)
})

test('깨진 지문을 저장한 서버의 주소로 추가하거나 바꾸면 그 개요와 같은 까닭을 말하고, 없는 버튼을 누르라고 하지 않는다', async (t) => {
  const ssh = await server(t)
  const s = setup(t)
  const broken = s.value(await s.data.servers.save(draft(ssh.port, passwordAuth, { name: 'brk' })))
  await s.data.servers.setHostKey(broken.id, { type: 'ED25519', fingerprint: 'broken' })
  const other = s.value(await s.data.servers.save(draft(1, passwordAuth, { name: 'other' })))
  for (const start of [() => s.checks.start(WIN, draft(ssh.port, passwordAuth, { name: 'new' })), () => s.checks.startEdit(WIN, other.id, draft(ssh.port, passwordAuth, { name: 'other' }))]) {
    const failed = await s.until(s.value(start()), 'failed')
    const step = failed.steps[2]!
    assert.deepEqual(
      [step.blocked, step.detail, step.todo, step.changedKey],
      ['stored-broken', "'brk' 서버의 저장된 지문의 형식이 잘못돼서 연결을 막았어요", ["'brk' 서버를 목록에서 삭제한 뒤 다시 추가해 주세요"], undefined]
    )
  }
  await quiet(t, ssh)
})

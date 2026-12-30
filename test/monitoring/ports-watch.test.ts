// 열린 포트를 읽는 때와 sudo: 진짜 sshd(127.0.0.1)에 가짜 /proc를 읽히고 가짜 sudo를 쓴다. 이 컴퓨터의 sudo는 부르지 않는다.
// 서버의 sudo 기록에 남는 줄은 가짜 sudo가 불린 수다
import assert from 'node:assert/strict'
import { chmodSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import ssh2 from 'ssh2'
import type { CommandEntry } from '../../src/main/log/record'
import { createPortsWatch } from '../../src/main/monitoring/ports/watch'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { Server } from '../../src/shared/models/server'
import { fakeProc } from '../helpers/fake-proc'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { until } from '../helpers/pool'

const skip = skipSshd || process.platform === 'win32'
const MINUTE = 60_000

async function setup(t: TestContext, mode: SudoMode, { self = 1000, waitMs = 5000, lostProbes = 0 } = {}) {
  const server = await practiceSshd(t)
  const socket = connect(server.port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: userInfo().username, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(5000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(server.key.private) as ssh2.ParsedKey
  assert.ok((await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(5000) })).ok)

  // 22는 내 것, 5432는 다른 계정의 것(폴더를 못 읽는다). sudo가 비밀번호를 받으면 읽게 된다
  // 임시 폴더를 지우기 전에 권한을 돌려놔야 해서 tempDir보다 먼저 건다
  let closed = ''
  t.after(() => closed && chmodSync(closed, 0o755))
  const proc = fakeProc({ tcp: [[22, '0A', 1000, 11], [5432, '0A', 70, 12]], self })
  proc.process(100, 'sshd', ['socket:[11]'])
  proc.process(200, 'postgres', ['socket:[12]'])
  closed = join(proc.dir, '200', 'fd')
  chmodSync(closed, 0)
  const sudo = fakeSudo(mode)
  sudo.hook(`chmod 755 '${closed}'`)

  const logged: CommandEntry[] = []
  const log = { record: (entry: CommandEntry) => void logged.push(entry) }
  const admin = createAdmin({ sudo: sudo.path, log, waitMs })
  t.after(() => admin.forgetAll())
  // 처음 몇 번은 답을 못 받은 셈(묻다가 끊김)
  let lost = lostProbes
  const flaky = { ...admin, probe: (...args: Parameters<typeof admin.probe>) => (lost-- > 0 ? Promise.reject(new Error('끊김')) : admin.probe(...args)) }
  let current = opened.connection
  const saved = { id: 'a', name: 'practice', host: '127.0.0.1', port: server.port, user: userInfo().username } as Server

  let skew = 0
  const timers: { due: number; work: () => void; live: boolean }[] = []
  const mono = (): number => performance.now() + skew
  let changes = 0
  const watch = createPortsWatch({
    servers: () => ['a'],
    server: () => saved,
    connection: () => current,
    info: () => ({ os: 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    admin: flaky,
    log,
    changed: () => void changes++,
    at: { proc: proc.dir, passwd: proc.passwd },
    clock: {
      now: () => Date.now() + skew,
      mono,
      after(ms, work) {
        const timer = { due: mono() + ms, work, live: true }
        timers.push(timer)
        return () => void (timer.live = false)
      }
    }
  })
  t.after(() => watch.stop())
  /** ms가 지난 셈 치고 때가 된 읽기를 돌려 끝나기를 기다린다. 읽을 때가 아니면 false */
  async function pass(ms: number): Promise<boolean> {
    skew += ms
    const due = timers.filter((timer) => timer.live && timer.due <= mono())
    if (due.length === 0) return false
    const before = changes
    for (const timer of due) {
      timer.live = false
      timer.work()
    }
    await until(() => changes > before && timers.some((timer) => timer.live), '읽기', 10_000)
    return true
  }
  const names = (): (string | null)[] => watch.view('a')!.ports!.map((port) => port.process)
  /** 다시 뜬 서비스: 새 inode로 */
  let inode = 100
  const restart = (): void => {
    inode++
    const table = fakeProc({ tcp: [[22, '0A', 1000, 11], [5432, '0A', 70, inode]] })
    rmSync(join(proc.dir, 'net'), { recursive: true })
    renameSync(join(table.dir, 'net'), join(proc.dir, 'net'))
    chmodSync(closed, 0o755)
    rmSync(join(closed, '0'))
    symlinkSync(`socket:[${inode}]`, join(closed, '0'))
    chmodSync(closed, 0)
  }
  // 인자의 글이 여러 줄이라 -k로 시작하는 줄만 센다
  const sudoCalls = (): number => sudo.calls().filter((line) => line.startsWith('-k ')).length
  /** 끊겼다가 새 연결로 */
  const reconnect = (): void => {
    current = { ...current }
    watch.sync()
  }
  return { server: saved, unhide: `chmod 755 '${closed}'`, proc, reconnect, watch, pass, names, restart, sudo, sudoCalls, logged, admin, open: watch.want('a', () => true) }
}

test('비밀번호 sudo: 한 번만 알아보고, 누르기 전에는 root로 하지 않는다. 틀리면 말하고, 맞으면 기억한다', { skip }, async (t) => {
  const s = await setup(t, 'password')
  assert.ok(await s.pass(0))
  assert.deepEqual([s.names(), s.watch.view('a')!.portNames, s.sudoCalls()], [['sshd', null], 'ask', 1])
  for (let i = 0; i < 3; i++) assert.ok(await s.pass(MINUTE))
  assert.equal(s.sudoCalls(), 1)
  assert.deepEqual(await s.watch.names('a'), { ok: true, value: 'password' })
  const wrong = await s.watch.unlock('a', Buffer.from('nope'))
  assert.ok(!wrong.ok && wrong.message.startsWith('비밀번호가 틀렸거나'), JSON.stringify(wrong))
  assert.equal(s.watch.view('a')!.portNames, 'ask')
  const typed = Buffer.from(s.sudo.password)
  assert.deepEqual(await s.watch.unlock('a', typed), { ok: true, value: true })
  assert.ok(typed.every((byte) => byte === 0))
  assert.deepEqual([s.names(), s.watch.view('a')!.portNames, s.sudoCalls()], [['sshd', 'postgres'], undefined, 3])
  // 관리자 권한으로 읽은 것은 기록에 늘 남고 비밀번호는 없다
  assert.equal(s.logged.filter((e) => e.label === '관리자 권한으로 포트의 프로그램 이름 찾기').length, 2)
  assert.ok(!JSON.stringify(s.logged).includes(s.sudo.password))
  // 새로 뜬 것은 기억한 비밀번호가 있어도 저절로 하지 않는다
  s.restart()
  assert.ok(await s.pass(MINUTE))
  assert.deepEqual([s.names(), s.watch.view('a')!.portNames, s.sudoCalls()], [['sshd', null], 'ask', 3])
  assert.deepEqual(await s.watch.names('a'), { ok: true, value: 'done' })
  assert.equal(s.sudoCalls(), 4)
})

test('NOPASSWD: 처음 보는 것이 있을 때만 저절로, 서비스가 계속 다시 떠도 10분에 한 번', { skip }, async (t) => {
  const s = await setup(t, 'nopasswd')
  assert.ok(await s.pass(0))
  // 알아보기 한 번, 이름 찾기 한 번
  assert.equal(s.sudoCalls(), 2)
  assert.equal(s.watch.view('a')!.portNames, undefined)
  for (let i = 0; i < 4; i++) assert.ok(await s.pass(MINUTE))
  assert.equal(s.sudoCalls(), 2)
  for (let i = 0; i < 4; i++) {
    s.restart()
    assert.ok(await s.pass(MINUTE))
  }
  assert.equal(s.sudoCalls(), 2)
  s.restart()
  assert.ok(await s.pass(3 * MINUTE))
  assert.equal(s.sudoCalls(), 3)
  assert.equal(s.logged.filter((e) => e.label.startsWith('관리자 권한으로 포트') && e.requester === 'app').length, 2)
})

test('root로 로그인했으면 sudo를 부르지 않는다. 안 보고 있으면 읽지 않는다', { skip }, async (t) => {
  const s = await setup(t, 'password', { self: 0 })
  assert.ok(await s.pass(0))
  assert.deepEqual([s.sudoCalls(), s.watch.view('a')!.portNames], [0, undefined])
  s.open()
  assert.equal(await s.pass(10 * MINUTE), false)
})

test('답하지 않는 sudo: 화면은 두고, 다시 저절로 부르지 않는다', { skip }, async (t) => {
  const s = await setup(t, 'silent', { waitMs: 500 })
  assert.ok(await s.pass(0))
  assert.deepEqual([s.names(), s.watch.view('a')!.portNames], [['sshd', null], 'ask'])
  const got = await s.watch.unlock('a', Buffer.from('x'))
  assert.ok(!got.ok && got.message === '이 서버의 sudo는 앱에서 쓸 수 없어요', JSON.stringify(got))
  assert.ok(await s.pass(MINUTE))
  assert.equal(s.sudoCalls(), 2)
})

test('다시 켠 서버: 연결이 끊겼다 붙어도 옛 이름을 남기지 않는다', { skip }, async (t) => {
  const s = await setup(t, 'password', { self: 0 })
  assert.ok(await s.pass(0))
  assert.equal(s.names()[0], 'sshd')
  // 같은 inode를 다른 것이 쓴다
  writeFileSync(join(s.proc.dir, '100', 'comm'), 'other\n')
  s.reconnect()
  assert.ok(await s.pass(MINUTE))
  assert.equal(s.names()[0], 'sshd')
  writeFileSync(join(s.proc.dir, 'sys/kernel/random/boot_id'), 'boot-2\n')
  s.reconnect()
  assert.ok(await s.pass(MINUTE))
  assert.equal(s.names()[0], 'other')
})

test('sudo를 묻다가 끊기면 다음 연결에서 한 번 더 묻는다', { skip }, async (t) => {
  const s = await setup(t, 'password', { lostProbes: 1 })
  assert.ok(await s.pass(0))
  assert.ok(await s.pass(MINUTE))
  // 같은 연결에서는 다시 묻지 않는다
  assert.deepEqual([s.watch.view('a')!.portNames, s.sudoCalls()], [undefined, 0])
  // 다시 붙어도 10분 안에는 묻지 않는다
  s.reconnect()
  assert.ok(await s.pass(MINUTE))
  assert.equal(s.sudoCalls(), 0)
  assert.ok(await s.pass(10 * MINUTE))
  assert.deepEqual([s.watch.view('a')!.portNames, s.sudoCalls()], ['ask', 1])
})

test('이름 찾기가 도는 동안 창을 닫으면 맞는 비밀번호여도 기억하지 않고 이름도 보이지 않는다', { skip }, async (t) => {
  const s = await setup(t, 'password')
  assert.ok(await s.pass(0))
  s.sudo.hook(`${s.unhide}\nsleep 0.6`)
  const asking = s.watch.unlock('a', Buffer.from(s.sudo.password))
  await until(() => s.sudo.received().length === 1, '비밀번호')
  s.watch.cancel('a')
  const got = await asking
  assert.deepEqual([got.ok, !got.ok && got.message], [false, '그만뒀어요'])
  assert.deepEqual([s.admin.silent(s.server), s.names()], [false, ['sshd', null]])
})

test('목록을 읽는 차례를 기다리는 동안 화면을 잠그면 비밀번호를 보내지 않는다', { skip }, async (t) => {
  const s = await setup(t, 'password')
  assert.ok(await s.pass(0))
  const reading = s.pass(MINUTE)
  const typed = Buffer.from(s.sudo.password)
  const asking = s.watch.unlock('a', typed)
  s.admin.forgetAll()
  // 잠그는 그 자리에서 지운다
  assert.ok(typed.every((byte) => byte === 0))
  await reading
  assert.equal((await asking).ok, false)
  assert.deepEqual([s.admin.silent(s.server), s.sudo.received()], [false, []])
})

test('이름 찾기가 도는 동안 화면을 잠그면 까닭을 말한다', { skip }, async (t) => {
  const s = await setup(t, 'password')
  assert.ok(await s.pass(0))
  s.sudo.hook(`${s.unhide}\nsleep 0.6`)
  const asking = s.watch.unlock('a', Buffer.from(s.sudo.password))
  await until(() => s.sudo.received().length === 1, '비밀번호')
  s.admin.forgetAll()
  const got = await asking
  assert.deepEqual([got.ok, !got.ok && got.message], [false, '화면이 잠겨서 이름을 보지 않았어요. 다시 넣어 주세요'])
})

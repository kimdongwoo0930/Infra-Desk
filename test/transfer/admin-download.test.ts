// 관리자 권한 다운로드. 가짜 sudo의 절대 경로와 상자 서버, 임시 폴더만. 가짜라 권한은 안 오르므로,
// '비밀번호가 맞으면 읽을 수 있게 된다'를 sudo가 시작하기 전에 권한을 풀어 흉내 낸다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { skipBoxed } from '../helpers/boxed-sshd'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

const skip = skipBoxed || process.getuid?.() === 0

/** 임시 폴더가 먼저 지워졌을 수 있다 */
const restore = (path: string, mode = 0o600): void => void (existsSync(path) && chmodSync(path, mode))

async function rooted(t: TestContext, mode: SudoMode = 'password', { options = {}, extra = {}, idle }: { options?: Parameters<typeof boxed>[1]; extra?: Parameters<typeof boxed>[2]; idle?: number } = {}) {
  const sudo = fakeSudo(mode)
  const admin = createAdmin({ sudo: sudo.path, log: { record: () => {} }, ...(idle && { idleMs: idle }) })
  t.after(() => admin.forgetAll())
  /** 임시 폴더를 지우기 전에 권한을 돌려 둔다. 먼저 걸어야 먼저 돈다 */
  const undo: (() => void)[] = []
  t.after(() => undo.forEach((one) => one()))
  const s = await boxed(t, { admin, idleMs: () => 60_000, ...options }, extra)
  const server = () => s.data.servers.get(s.id)!
  const unlock = async (): Promise<void> => {
    const made = await s.connect(server(), new AbortController().signal)
    assert.ok(made.ok)
    t.after(() => made.connection.close())
    await admin.unlock(server(), made.connection, Buffer.from(sudo.password))
  }
  /** 사용자는 못 읽고 root는 읽는 파일 */
  const secret = (...names: string[]): string => {
    const path = s.at(...names)
    writeFileSync(path, `secret ${names.join('/')}`, { mode: 0o644 })
    chmodSync(path, 0)
    undo.push(() => restore(path))
    return path
  }
  const opens = (...paths: string[]): void => sudo.hook(paths.map((path) => `chmod u+r '${path}'`).join('\n'))
  const line = () => s.transfers.list()[0]!
  const ended = () => until(() => !['waiting', 'running'].includes(line().state), '끝', 20_000)
  const mode_ = (path: string): number => statSync(path).mode & 0o777
  return { s, admin, sudo, undo, unlock, secret, opens, line, ended, modeOf: mode_ }
}

test('고른 파일이 막히면 비밀번호 전에는 읽을 것만 주고, 받은 뒤에는 관리자로 다시 훑어 나만 읽게 받는다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, secret, opens, modeOf } = await rooted(t)
  writeFileSync(s.at('open'), 'open', { mode: 0o644 })
  const locked = secret('locked')
  const first = ok(await s.transfers.look(s.id, [s.at('open'), locked]))
  assert.deepEqual([first.files, first.needsAdmin, first.admin, first.skipped.denied], [1, true, undefined, 1])
  const early = await s.transfers.lookAsAdmin(s.id)
  assert.equal(!early.ok && early.code, 'need-admin')

  opens(locked)
  await unlock()
  const again = ok(await s.transfers.lookAsAdmin(s.id))
  assert.deepEqual([again.files, again.admin, again.needsAdmin], [2, true, undefined])
  ok(await s.transfers.start(s.id, again.ticket, []))
  // 줄이 둘이다. 둘 다 끝나기를 기다린다
  const lines = await s.settled()
  assert.deepEqual(lines.map((one) => [one.state, one.admin]), [['done', true], ['done', true]])
  assert.equal(readFileSync(s.local('locked'), 'utf8'), 'secret locked')
  // 가짜 sudo가 u+r만 풀어서 서버의 권한이 0400이다
  assert.deepEqual([modeOf(s.local('open')), modeOf(s.local('locked'))], [0o600, 0o400])
})

test('막힌 것뿐이면 need-admin, 묻지 않는 sudo면 처음부터 관리자로, 폴더는 나만', { skip, timeout: 150_000 }, async (t) => {
  const asks = await rooted(t)
  const only = await asks.s.transfers.look(asks.s.id, [asks.secret('only')])
  assert.equal(!only.ok && only.code, 'need-admin')

  const free = await rooted(t, 'nopasswd')
  mkdirSync(free.s.at('dir'))
  writeFileSync(free.s.at('dir', 'in'), 'in', { mode: 0o644 })
  for (const [name, bits] of [['run', 0o755], ['read', 0o440]] as const) {
    writeFileSync(free.s.at('dir', name), name)
    chmodSync(free.s.at('dir', name), bits)
  }
  mkdirSync(free.s.at('dir', 'shut'), { mode: 0 })
  free.undo.push(() => restore(free.s.at('dir', 'shut'), 0o700))
  const look = ok(await free.s.transfers.look(free.s.id, [free.s.at('dir')]))
  assert.deepEqual([look.admin, look.needsAdmin], [true, undefined])
  ok(await free.s.transfers.start(free.s.id, look.ticket, []))
  await free.ended()
  assert.deepEqual([free.line().state, ...['', 'in', 'run', 'read'].map((name) => free.modeOf(free.s.local('dir', name)))], ['done', 0o700, 0o600, 0o700, 0o400])
  // 폴더와 읽기 전용이 된 것에도 "인터넷에서 받음" 표시가 있다
  if (process.platform === 'darwin') for (const name of ['', 'read']) assert.match(spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', free.s.local('dir', name)], { encoding: 'utf8' }).stdout, /^0081;/, name)
})

test('옮기다 막힌 줄은 canAdmin이고, 관리자로 바꾸면 남은 파일만 다시 받는다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, secret, opens, line, ended, modeOf } = await rooted(t)
  mkdirSync(s.at('dir'))
  writeFileSync(s.at('dir', 'fine'), 'fine', { mode: 0o644 })
  const locked = secret('dir', 'locked')
  const look = ok(await s.transfers.look(s.id, [s.at('dir')]))
  assert.equal(look.needsAdmin, undefined)
  ok(await s.transfers.start(s.id, look.ticket, []))
  await ended()
  assert.deepEqual([line().state, line().canAdmin, line().left, line().admin], ['stopped', true, 1, undefined])

  const early = s.transfers.resume(line().id, undefined, undefined, false)
  assert.equal(early.ok, true)
  await ended()
  opens(locked)
  await unlock()
  s.transfers.resume(line().id, undefined, undefined, true)
  await ended()
  assert.deepEqual([line().state, line().admin, line().canAdmin, line().filesDone], ['done', true, undefined, 2])
  assert.equal(modeOf(s.local('dir', 'locked')), 0o400)
})

test('차례를 기다리던 관리자 줄을 취소하거나 끊기면 통로를 놓아, 쉬는 시간이 지나면 비밀번호를 잊는다', { skip, timeout: 180_000 }, async (t) => {
  const MB = 1024 * 1024
  for (const cut of [false, true]) {
    const { s, admin, unlock, opens, undo } = await rooted(t, 'password', { options: { retryMs: [60_000], filesPerServer: 1, filesPerChannel: 1 }, extra: { slow: { downRate: 6 * MB } }, idle: 1500 })
    const get = (id: number) => s.transfers.list().find((one) => one.id === id)!
    const started = async (look: { ok: boolean }): Promise<number> => ok(await s.transfers.start(s.id, ok(look as Awaited<ReturnType<typeof s.transfers.look>>).ticket, []))[0]!
    // 첫 줄: 하나가 막혀 실패한다. 다시 하면 차례를 먼저 가져간다
    mkdirSync(s.at('plain'))
    for (let n = 0; n < 3; n++) writeFileSync(s.at('plain', `f${n}`), Buffer.alloc(12 * MB, n))
    for (const name of ['f0', 'f1']) chmodSync(s.at('plain', name), 0)
    undo.push(() => ['f0', 'f1'].forEach((name) => restore(s.at('plain', name))))
    const first = await started(await s.transfers.look(s.id, [s.at('plain')]))
    await until(() => get(first).state === 'stopped', '첫 줄 멈춤', 15_000)
    // 둘째: 관리자 줄
    mkdirSync(s.at('adm'))
    for (let n = 0; n < 6; n++) writeFileSync(s.at('adm', `g${n}`), Buffer.alloc(4 * MB, n))
    mkdirSync(s.at('adm', 'shut'), { mode: 0 })
    undo.push(() => restore(s.at('adm', 'shut'), 0o700))
    opens(s.at('adm', 'shut'))
    ok(await s.transfers.look(s.id, [s.at('adm')]))
    await unlock()
    const second = await started(await s.transfers.lookAsAdmin(s.id))
    await until(() => get(second).filesDone >= 1, '관리자 줄이 도는 중', 15_000)
    for (const name of ['f0', 'f1']) restore(s.at('plain', name))
    s.transfers.resume(first)
    await until(() => get(first).state === 'running' && get(first).bytesDone > 13 * MB, '첫 줄이 차례를 가져감', 15_000)
    if (cut) {
      s.proxy!.cut()
      await stops(() => get(second).state === 'paused', '멈춤')
    }
    s.transfers.cancel(second)
    await until(() => !admin.silent(s.data.servers.get(s.id)!), '비밀번호를 잊음', 8000)
    s.transfers.cancel(first)
  }
})

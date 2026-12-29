// 관리자 권한 다운로드. 가짜 sudo의 절대 경로와 상자 서버, 임시 폴더만. 가짜라 권한은 안 오르므로,
// '비밀번호가 맞으면 읽을 수 있게 된다'를 sudo가 시작하기 전에 권한을 풀어 흉내 낸다
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { skipBoxed } from '../helpers/boxed-sshd'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'

const skip = skipBoxed || process.getuid?.() === 0

/** 임시 폴더가 먼저 지워졌을 수 있다 */
const restore = (path: string, mode = 0o600): void => void (existsSync(path) && chmodSync(path, mode))

async function rooted(t: TestContext, mode: SudoMode = 'password') {
  const sudo = fakeSudo(mode)
  const admin = createAdmin({ sudo: sudo.path, log: { record: () => {} } })
  t.after(() => admin.forgetAll())
  /** 임시 폴더를 지우기 전에 권한을 돌려 둔다. 먼저 걸어야 먼저 돈다 */
  const undo: (() => void)[] = []
  t.after(() => undo.forEach((one) => one()))
  const s = await boxed(t, { admin, idleMs: () => 60_000 })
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

test('고른 파일이 막히면 비밀번호 전에는 읽을 것만 주고, 받은 뒤에는 관리자로 다시 훑어 나만 읽게 받는다', { skip, timeout: 60_000 }, async (t) => {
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
  assert.deepEqual([modeOf(s.local('open')), modeOf(s.local('locked'))], [0o600, 0o600])
})

test('막힌 것뿐이면 need-admin, 묻지 않는 sudo면 처음부터 관리자로, 폴더는 나만', { skip, timeout: 60_000 }, async (t) => {
  const asks = await rooted(t)
  const only = await asks.s.transfers.look(asks.s.id, [asks.secret('only')])
  assert.equal(!only.ok && only.code, 'need-admin')

  const free = await rooted(t, 'nopasswd')
  mkdirSync(free.s.at('dir'))
  writeFileSync(free.s.at('dir', 'in'), 'in', { mode: 0o644 })
  mkdirSync(free.s.at('dir', 'shut'), { mode: 0 })
  free.undo.push(() => restore(free.s.at('dir', 'shut'), 0o700))
  const look = ok(await free.s.transfers.look(free.s.id, [free.s.at('dir')]))
  assert.deepEqual([look.admin, look.needsAdmin], [true, undefined])
  ok(await free.s.transfers.start(free.s.id, look.ticket, []))
  await free.ended()
  assert.deepEqual([free.line().state, free.modeOf(free.s.local('dir')), free.modeOf(free.s.local('dir', 'in'))], ['done', 0o700, 0o600])
})

test('옮기다 막힌 줄은 canAdmin이고, 관리자로 바꾸면 남은 파일만 다시 받는다', { skip, timeout: 60_000 }, async (t) => {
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
  assert.equal(modeOf(s.local('dir', 'locked')), 0o600)
})

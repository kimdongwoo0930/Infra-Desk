// 줄이 여럿일 때 끊겨도, 누르지 않았는데 사용자용 로그인(1Password 승인 창이 뜰 수 있는 쪽)이 나가지 않는다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TransfersOptions } from '../../src/main/ssh/transfer/transfers'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { skipBoxed } from '../helpers/boxed-sshd'
import { fakeSudo } from '../helpers/fake-sudo'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

const MB = 1024 * 1024

test('여섯 줄이 도는 중에 끊기면 모두 멈추고 로그인하지 않는다', { skip: skipBoxed, timeout: 150_000 }, async (t) => {
  const logins: string[] = []
  let real: TransfersOptions['connect']
  const via =
    (kind: string): TransfersOptions['connect'] =>
    (server, signal) => {
      logins.push(kind)
      return real(server, signal)
    }
  const s = await boxed(t, { retryMs: [60_000], online: () => false, idleMs: () => 60_000, connect: via('connect'), quietConnect: via('quiet') }, { slow: { rate: 2 * MB } })
  real = s.connect
  const folder = s.at('www')
  mkdirSync(folder)
  for (let n = 0; n < 6; n++) {
    const local = join(s.into, `big${n}`)
    writeFileSync(local, randomBytes(8 * MB))
    const look = ok(await s.transfers.lookUpload(s.id, folder, [local]))
    ok(await s.transfers.start(s.id, look.ticket, []))
  }
  await until(() => s.transfers.list().some((one) => one.bytesDone > MB), '옮기는 중', 20_000)
  const before = logins.length
  s.proxy!.cut()
  await new Promise((resolve) => setTimeout(resolve, 1500))
  assert.deepEqual(logins.slice(before), [])
  await stops(() => s.transfers.list().every((one) => one.state === 'done' || one.state === 'paused'), '여섯 줄이 모두 멈춤', 0)
  // 부하가 있으면 줄을 더하는 동안 앞의 줄이 끝난다. 돌지 않고 기다리던 뒤의 줄은 반드시 멈춘다
  assert.deepEqual(s.transfers.list().filter((one) => one.state !== 'done' && one.state !== 'paused'), [])
  assert.deepEqual(s.transfers.list().slice(-2).map((one) => one.state), ['paused', 'paused'])
})

// 가짜 sudo라 권한은 안 오르므로, sudo가 시작하기 전에 권한을 풀어 root가 읽는 것을 흉내 낸다
test('기다리던 관리자 줄도 같이 멈추고 로그인하지 않는다', { skip: skipBoxed || process.getuid?.() === 0, timeout: 150_000 }, async (t) => {
  const logins: string[] = []
  let real: TransfersOptions['connect']
  const via =
    (kind: string): TransfersOptions['connect'] =>
    (server, signal) => {
      logins.push(kind)
      return real(server, signal)
    }
  const sudo = fakeSudo()
  const admin = createAdmin({ sudo: sudo.path, log: { record: () => {} } })
  t.after(() => admin.forgetAll())
  const locks: string[] = []
  // 임시 폴더를 지우기 전에 권한을 돌려 둔다. 먼저 걸어야 먼저 돈다
  t.after(() => locks.forEach((path) => void (existsSync(path) && chmodSync(path, 0o600))))
  const s = await boxed(t, { admin, retryMs: [60_000], online: () => false, idleMs: () => 60_000, connect: via('connect'), quietConnect: via('quiet') }, { slow: { downRate: MB } })
  real = s.connect
  // 채널이 다 차서, 마지막에 더한 관리자 줄은 이 연결에서 돈 적 없이 기다린다
  const plains = [1, 2, 3, 4, 5, 6].map((n) => s.at(`plain${n}`))
  for (const path of plains) writeFileSync(path, randomBytes(8 * MB))
  const server = () => s.data.servers.get(s.id)!
  const made = await real(server(), new AbortController().signal)
  assert.ok(made.ok)
  t.after(() => made.connection.close())
  // 비밀번호는 먼저 받아 둔다. 일반 줄이 도는 동안 훑기만 하게
  await admin.unlock(server(), made.connection, Buffer.from(sudo.password))
  for (const path of plains) {
    const plain = ok(await s.transfers.look(s.id, [path]))
    ok(await s.transfers.start(s.id, plain.ticket, []))
  }
  // 관리자 줄 둘. 관리자의 조각 자리는 하나라 둘째는 기다린다
  for (const name of ['locked1', 'locked2']) {
    const locked = s.at(name)
    locks.push(locked)
    writeFileSync(locked, randomBytes(16 * MB))
    chmodSync(locked, 0)
    const found = ok(await s.transfers.look(s.id, [locked]))
    assert.equal(found.admin, true)
    ok(await s.transfers.start(s.id, found.ticket, []))
    chmodSync(locked, 0o600)
  }
  await until(() => s.transfers.list().some((one) => one.bytesDone > MB), '옮기는 중', 20_000)
  const added = s.transfers.list().at(-1)!
  assert.deepEqual([added.admin, added.state], [true, 'waiting'])
  const before = logins.length
  s.proxy!.cut()
  await new Promise((resolve) => setTimeout(resolve, 1500))
  assert.deepEqual(logins.slice(before), [])
  // 관리자 줄을 차리는 동안 앞의 일반 줄은 끝났을 수 있다
  assert.deepEqual(s.transfers.list().filter((one) => one.state !== 'done' && one.state !== 'paused'), [])
  assert.deepEqual(s.transfers.list().slice(-2).map((one) => one.state), ['paused', 'paused'])
})

test('[모두 이어서]나 저절로 이어 한 로그인이 거절되면, 줄이 몇이든 로그인은 한 번이다', { skip: skipBoxed, timeout: 180_000 }, async (t) => {
  for (const count of [2, 3, 6]) {
    const logins: string[] = []
    let down = false
    let real: TransfersOptions['connect']
    const via =
      (kind: string): TransfersOptions['connect'] =>
      async (server, signal) => {
        logins.push(kind)
        if (!down) return real(server, signal)
        await new Promise((resolve) => setTimeout(resolve, 100))
        return { ok: false, code: 'denied' } as Awaited<ReturnType<TransfersOptions['connect']>>
      }
    const s = await boxed(t, { retryMs: [60_000], online: () => true, idleMs: () => 60_000, connect: via('connect'), quietConnect: via('quiet') }, { slow: { rate: 2 * MB } })
    real = s.connect
    const folder = s.at('www')
    mkdirSync(folder)
    for (let n = 0; n < count; n++) {
      const local = join(s.into, `big${n}`)
      writeFileSync(local, randomBytes(3 * MB))
      const look = ok(await s.transfers.lookUpload(s.id, folder, [local]))
      ok(await s.transfers.start(s.id, look.ticket, []))
    }
    await until(() => s.transfers.list().some((one) => one.bytesDone > MB / 2), '옮기는 중', 20_000)
    down = true
    s.proxy!.cut()
    await stops(() => s.transfers.list().every((one) => one.state === 'paused' || one.state === 'done'), '멈춤')
    await new Promise((resolve) => setTimeout(resolve, 300))
    for (const press of [() => s.transfers.resumeAll(s.id), () => s.transfers.connected(s.id)]) {
      const before = logins.length
      press()
      await new Promise((resolve) => setTimeout(resolve, 1500))
      assert.ok(logins.length - before <= 1, `줄 ${count}개: ${logins.slice(before).join()}`)
    }
  }
})

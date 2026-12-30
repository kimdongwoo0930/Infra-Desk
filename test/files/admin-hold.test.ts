// 연결마다 하나인 관리자 통로와, 전송이 붙드는 통로. 진짜 sshd와 가짜 sudo로
import assert from 'node:assert/strict'
import { userInfo } from 'node:os'
import { test, type TestContext } from 'node:test'
import { createAdmin, type AdminOptions } from '../../src/main/ssh/admin/admin'
import { SudoError } from '../../src/main/ssh/admin/sudo'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import { userConnect } from '../../src/main/ssh/pool/userConnect'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { setup, until } from '../helpers/pool'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'

const PASSWORD = 'sudo-pass'
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const script = { label: '확인', script: 'echo hi\n', requester: 'user', risk: 'read' } as const
const limits = () => ({ signal: new AbortController().signal, timeoutMs: 5000 })

async function practice(t: TestContext, mode: SudoMode = 'password', options: Partial<AdminOptions> = {}) {
  const sudo = fakeSudo(mode, PASSWORD)
  const sshd = await practiceSshd(t)
  const base = setup(t, [sshd.port], { enabled: false, knownHosts: `[127.0.0.1]:${sshd.port} ${sshd.host.line}\n` })
  const saved = await base.save(base.draft(sshd.port, { user: userInfo().username }, { kind: 'key-path', path: sshd.key.path }))
  const server = base.data.servers.get(saved.id)!
  const stepOptions = { log: { record: () => {} }, os: 'mac' as const, home: () => base.home, agentSocket: () => undefined }
  const signLine = createSignLine()
  const connect = async () => {
    const made = await userConnect({ data: base.data, stepOptions, signLine, hostKeyPassed: base.pool.hostKeyPassed, looked: () => {} }, server, new AbortController().signal)
    assert.ok(made.ok)
    const { connection } = made
    t.after(() => connection.close())
    return connection
  }
  const admin = createAdmin({ sudo: sudo.path, log: { record: () => {} }, ...options })
  t.after(() => admin.forgetAll())
  const [files, transfer] = [await connect(), await connect()]
  const unlock = () => admin.unlock(server, files, Buffer.from(sudo.password))
  return { server, admin, sudo, files, transfer, unlock }
}

const alive = async (session: { realpath(path: string): Promise<unknown> }): Promise<boolean> => session.realpath('.').then(() => true, () => false)

test('파일 연결에서 일하고 쉬어도 다른 연결이 붙든 통로는 남는다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'password', { channelIdleMs: 100 })
  await s.unlock()
  const held = await s.admin.hold(s.server, s.transfer)
  await s.admin.use(s.server, s.files, (root) => root.session.realpath('.'))
  await wait(400)
  assert.equal(s.admin.isOpen(s.server, s.files), false, '파일의 쉬는 통로는 닫는다')
  assert.equal(s.admin.isOpen(s.server, s.transfer), true)
  assert.equal(await alive(held.session), true)
  held.release()
  await until(() => !s.admin.isOpen(s.server, s.transfer), '놓으면 닫음')
  assert.equal(await alive(held.session), false)
})

test('붙든 동안은 쉬는 시간을 세지 않고, 놓은 때부터 센다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'password', { idleMs: 300 })
  await s.unlock()
  const held = await s.admin.hold(s.server, s.transfer)
  await wait(700)
  assert.equal(s.admin.remembered(s.server.id), true)
  held.release()
  assert.equal(s.admin.remembered(s.server.id), true)
  await until(() => !s.admin.remembered(s.server.id), '놓고 쉬면 잊음')
})

test('지워져도 붙든 통로는 옮기던 것을 잇고, 글은 비밀번호를 새로 받아야 돈다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'password', { maxMs: 500 })
  for (const how of ['잠금', '최대 시간'] as const) {
    await s.unlock()
    const held = await s.admin.hold(s.server, s.transfer)
    const ran = await held.run(script, limits())
    assert.match(ran.ok ? ran.stdout : '', /hi/)
    if (how === '잠금') s.admin.forgetAll()
    else await until(() => !s.admin.remembered(s.server.id), '지워짐')
    assert.equal(await alive(held.session), true, how)
    await assert.rejects(held.run(script, limits()), (error) => error instanceof SudoError && error.kind === 'need-password')
    // 새로 받으면 붙들고 있던 줄도 그것을 쓴다
    await s.unlock()
    const again = await held.run(script, limits())
    assert.match(again.ok ? again.stdout : '', /hi/, how)
    held.release()
    held.release()
    s.admin.forgetAll()
  }
})

test('비밀번호가 없으면 붙들지 못한다. 묻지 않는 sudo면 그냥 붙든다', { skip: skipSshd }, async (t) => {
  const s = await practice(t)
  await assert.rejects(s.admin.hold(s.server, s.transfer), (error) => error instanceof SudoError && error.kind === 'need-password')
  assert.equal(s.admin.isOpen(s.server, s.transfer), false)
  s.sudo.set('nopasswd')
  const held = await s.admin.hold(s.server, s.transfer)
  assert.equal(await alive(held.session), true)
  held.release()
})

test('sudo의 캐시가 있어도 확인할 때 묻게 해서 기억한다. 다른 연결에서 되풀이해 묻지 않는다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'cached')
  assert.equal((await s.admin.probe(s.server, s.files)).sudo, 'password')
  await s.unlock()
  assert.equal(s.admin.remembered(s.server.id), true)
  const held = await s.admin.hold(s.server, s.transfer)
  assert.equal((await held.run(script, limits())).ok, true)
  held.release()
})

test('답을 다 받아야 하는 글: 64KB를 넘어도 상한까지는 받고, 넘으면 too-big', { skip: skipSshd }, async (t) => {
  const s = await practice(t)
  await s.unlock()
  const big = { ...script, script: 'i=0; while [ $i -lt 2000 ]; do printf "%099d\\n" $i; i=$((i+1)); done\n' }
  const got = await s.admin.script(s.server, s.files, big, limits(), { maxBytes: 256 * 1024 })
  assert.ok(got.ok && got.stdout.startsWith(`${'0'.repeat(99)}\n`), JSON.stringify(got).slice(0, 200))
  const over = await s.admin.script(s.server, s.files, big, limits(), { maxBytes: 100 * 1024 })
  assert.deepEqual(over, { ok: false, code: 'too-big' })
})

test('기억한 것으로 막 시작한 읽는 글은 잠그면 보내지 않는다', { skip: skipSshd }, async (t) => {
  const s = await practice(t)
  await s.unlock()
  const sent = s.sudo.received().length
  const asking = s.admin.script(s.server, s.files, script, limits())
  s.admin.forgetAll()
  await assert.rejects(asking, (error) => error instanceof SudoError && error.kind === 'need-password')
  assert.equal(s.sudo.received().length, sent)
})

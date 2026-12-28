// sudo와 주고받기: 비밀번호를 언제 보내고, 무엇을 기억하고, 언제 지우는지. 진짜 sshd와 가짜 sudo로
import assert from 'node:assert/strict'
import { userInfo } from 'node:os'
import { test, type TestContext } from 'node:test'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { code, filesAt, ok, type FilesOptions } from '../helpers/files'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'

const PASSWORD = `p ss"w'rd $HOME \`x\` \\n 비밀 %H`

async function practice(t: TestContext, mode: SudoMode = 'password', options: FilesOptions = {}) {
  const sudo = fakeSudo(mode, PASSWORD)
  const server = await practiceSshd(t)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts, sudo: sudo.path, ...options }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const unlock = (password = PASSWORD) => made.files.unlock(made.saved.id, password)
  const asks = async () => ok(await made.files.sudoAsks(made.saved.id)).password
  const remembers = () => made.files.remembersAdmin(made.saved.id)
  return { ...made, sudo, unlock, asks, remembers }
}

test('비밀번호는 물음이 온 뒤에 글자 그대로 한 번 보내고, 맞으면 기억한다. 명령 글과 기록에는 없다', { skip: skipSshd }, async (t) => {
  const s = await practice(t)
  assert.equal(await s.asks(), true)
  ok(await s.unlock())
  assert.deepEqual(s.sudo.received(), [PASSWORD])
  assert.equal(s.remembers(), true)
  assert.equal(await s.asks(), false)
  for (const text of [...s.sudo.calls(), JSON.stringify(s.logged)]) assert.ok(!text.includes('비밀 %H'), text)
  assert.ok(s.logged.some((entry) => entry.label === '관리자 권한으로 파일 열기'))
})

test('틀리면 다시 보내지 않고 기억하지 않는다', { skip: skipSshd }, async (t) => {
  const s = await practice(t)
  const result = await s.unlock('wrong')
  assert.deepEqual([code(result), !result.ok && result.message], ['wrong-password', '비밀번호가 틀렸거나 sudo를 쓸 수 없는 계정이에요'])
  assert.deepEqual([s.sudo.received(), s.remembers()], [['wrong'], false])
  ok(await s.unlock())
})

test('권한 없는 계정, 한 번만 묻는 서버, requiretty는 틀린 것과 같은 말이다', { skip: skipSshd }, async (t) => {
  const s = await practice(t)
  for (const [mode, password] of [['not-sudoer', PASSWORD], ['one-try', 'wrong'], ['requiretty', PASSWORD]] as const) {
    s.sudo.set(mode)
    assert.equal(code(await s.unlock(password)), 'wrong-password', mode)
    assert.equal(s.remembers(), false, mode)
  }
})

test('다른 것을 묻거나 답이 없으면 비밀번호를 보내지 않고 쓸 수 없다고 한다', { skip: skipSshd }, async (t) => {
  // 답이 없는 것은 시간을 넘겨야 안다. 그 앞의 확인도 같은 시간을 쓰니 바쁜 컴퓨터에서도 넘지 않게 넉넉히
  const s = await practice(t, 'otp', { sudoWaitMs: 4000 })
  for (const mode of ['otp', 'silent'] as const) {
    s.sudo.set(mode)
    const result = await s.unlock()
    assert.deepEqual([code(result), !result.ok && result.message], ['sudo-unusable', '이 서버의 sudo는 앱에서 쓸 수 없어요'], mode)
  }
  assert.deepEqual([s.sudo.received(), s.remembers()], [[], false])
})

test('서버가 제때 답하지 않으면 그렇게 말한다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'password', { sudoWaitMs: 1 })
  const result = await s.unlock()
  assert.deepEqual([code(result), !result.ok && result.message], ['failed', '서버가 제때 답하지 않아서 확인하지 못했어요. 다시 해 주세요'])
  assert.deepEqual([s.sudo.received(), s.remembers()], [[], false])
})

test('묻지 않는 sudo에는 보내지 않고 기억하지 않는다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'nopasswd')
  assert.equal(await s.asks(), false)
  ok(await s.unlock())
  assert.deepEqual([s.sudo.received(), s.remembers()], [[], false])
})

test('sudo가 없거나 도중에 죽으면 기억하지 않는다. 앞에 찍힌 글은 버린다', { skip: skipSshd }, async (t) => {
  const s = await practice(t, 'dies')
  assert.notEqual(code(await s.unlock()), 'ok')
  assert.equal(s.remembers(), false)
  s.sudo.set('noisy')
  ok(await s.unlock())
  assert.equal(s.remembers(), true)
  const none = await practice(t, 'password', { sudo: '/nonexistent/infradesk-test-sudo' })
  assert.equal(code(await none.unlock()), 'sudo-unusable')
})

test('시간이 지나면, 잠그면, 서버를 바꾸거나 지우면 잊는다', { skip: skipSshd }, async (t) => {
  const short = await practice(t, 'password', { adminIdleMs: 150 })
  ok(await short.unlock())
  const deadline = Date.now() + 5000
  while (short.remembers() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(short.remembers(), false)

  const s = await practice(t)
  ok(await s.unlock())
  s.files.forgetAdmin()
  assert.equal(s.remembers(), false)

  ok(await s.unlock())
  const server = s.data.servers.get(s.saved.id)!
  s.data.servers.list = () => []
  s.data.servers.get = () => ({ ...server, user: `${server.user}-other` })
  s.files.serversChanged()
  assert.equal(s.remembers(), false)
})

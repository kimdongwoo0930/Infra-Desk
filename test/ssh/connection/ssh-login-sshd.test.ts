// 진짜 sshd로 키 로그인. 임시 설정·키, 127.0.0.1의 높은 포트, 사용자 권한. sshd가 없으면 건너뛴다
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { closedPort } from '../../helpers/net'
import { authStep, begin, DENIED, LOGGED, states } from '../../helpers/ssh-auth'
import { makeKey, type KeyFile } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'
import { NO_PENALTIES, SSHD } from '../../helpers/sshd'

const skip = process.platform === 'win32' || !existsSync(SSHD)

async function sshd(t: TestContext, hostKey: KeyFile, allowed: KeyFile[], extra: string[] = []) {
  const dir = tempDir()
  const port = await closedPort()
  const config = join(dir, 'sshd_config')
  const log = join(dir, 'log')
  const authorized = join(dir, 'authorized_keys')
  writeFileSync(authorized, allowed.map((k) => `${k.line}\n`).join(''), { mode: 0o600 })
  writeFileSync(
    config,
    [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${hostKey.path}`, `PidFile ${join(dir, 'pid')}`, 'UsePAM no', 'StrictModes no', `AuthorizedKeysFile ${authorized}`, ...NO_PENALTIES, 'LogLevel DEBUG3', ...extra].join('\n') + '\n'
  )
  const child = spawn(SSHD, ['-D', '-f', config, '-E', log], { stdio: 'ignore' })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  t.after(async () => {
    child.kill()
    await exited
  })
  for (let i = 0; i < 100; i++) {
    const up = await new Promise((resolve) => {
      const probe = connect(port, '127.0.0.1')
      probe.once('connect', () => resolve(Boolean(probe.destroy()))).once('error', () => resolve(false))
    })
    if (up) break
    await sleep(50)
  }
  return { port, log: () => readFileSync(log, 'utf8') }
}

test('진짜 sshd: 키 파일로 로그인, 없는 키는 거절, 비밀번호는 보내지 않는다', { skip }, async (t) => {
  const host = makeKey()
  const user = userInfo().username
  for (const key of [makeKey(), makeKey('rsa', 3072), makeKey('ecdsa', 256)]) {
    const server = await sshd(t, host, [key], ['PasswordAuthentication no', 'KbdInteractiveAuthentication no'])
    const ok = await begin(server.port, host, { kind: 'key-path', path: key.path }, { user }).done
    assert.deepEqual([states(ok), authStep(ok).detail], [LOGGED, '로그인했어요'])
    const no = await begin(server.port, host, { kind: 'key-path', path: makeKey().path }, { user }).done
    assert.equal(authStep(no).detail, '서버가 이 키를 받아주지 않았어요')
    const password = await begin(server.port, host, { kind: 'password', saved: false }, { user }).done
    assert.deepEqual([states(password), authStep(password).detail], [DENIED, '이 서버는 비밀번호 로그인을 받지 않아요'])
    await sleep(200)
    assert.match(server.log(), /Accepted publickey for/)
    assert.doesNotMatch(server.log(), /userauth-request for user \S+ service ssh-connection method password/)
  }
})

test('진짜 sshd: agent의 키가 많으면 서버가 끊은 것으로 알린다', { skip }, async (t) => {
  const host = makeKey()
  const wanted = makeKey()
  const server = await sshd(t, host, [wanted], ['MaxAuthTries 2'])
  const socket = join(tempDir(), 'a.sock')
  const child = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  t.after(async () => {
    child.kill()
    await exited
  })
  for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(20)
  for (const key of [makeKey(), makeKey(), makeKey(), wanted]) {
    execFileSync('ssh-add', ['-q', key.path], { env: { PATH: process.env['PATH'], SSH_AUTH_SOCK: socket }, stdio: 'ignore' })
  }
  const check = await begin(server.port, host, { kind: 'agent' }, { user: userInfo().username, agentSocket: () => socket }).done
  assert.deepEqual([states(check), authStep(check).detail], [DENIED, '로그인을 너무 여러 번 시도했다며 서버가 연결을 끊었어요'])
})

test('SHA-1 서명만 받는 서버에는 RSA 키로 서명하지 않는다 (키 파일, agent)', { skip }, async (t) => {
  const host = makeKey()
  const key = makeKey('rsa', 3072)
  const server = await sshd(t, host, [key], ['PubkeyAcceptedAlgorithms ssh-rsa'])
  const socket = join(tempDir(), 'a.sock')
  const child = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  t.after(async () => {
    child.kill()
    await exited
  })
  for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(20)
  execFileSync('ssh-add', ['-q', key.path], { env: { PATH: process.env['PATH'], SSH_AUTH_SOCK: socket }, stdio: 'ignore' })
  for (const auth of [{ kind: 'key-path', path: key.path }, { kind: 'agent' }] as const) {
    const check = await begin(server.port, host, auth, { user: userInfo().username, agentSocket: () => socket }).done
    assert.deepEqual([states(check), authStep(check).detail], [DENIED, '이 서버는 RSA 키를 오래된 SHA-1 방식으로만 받아요'], auth.kind)
  }
  await sleep(200)
  assert.doesNotMatch(server.log(), /Accepted publickey/)
})

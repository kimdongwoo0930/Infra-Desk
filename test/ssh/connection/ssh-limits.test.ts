// 서버나 키 파일이 앱을 멈추거나 비밀값을 오래 남기게 하지 못한다
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { kdfRoundsMax } from '../../../src/main/config/keys'
import { inspectKey, loadKey } from '../../../src/main/keys/inspectKey'
import { unlockKey } from '../../../src/main/keys/unlockKey'
import { openVerified } from '../../../src/main/ssh/connection/client'
import type { Credential } from '../../../src/main/ssh/connection/login'
import { BLOCKED, CHANGED_DURING_FACTS, CHANGED_DURING_LOGIN, UNKNOWN_LOGIN_LINK } from '../../../src/main/ssh/check/reasons'
import { authStep, begin, DENIED, LOGGED, loginServer, PASSPHRASE, PASSWORD, secrets, sendBanner, states } from '../../helpers/ssh-auth'
import { makeHome, makeKey, type KeyFile } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'

const HOST = makeKey()
const skip = process.platform === 'win32'
const keyAuth = { kind: 'key-path', path: '' } as const

test('PK_OK를 되풀이해도 키 파일은 한 번만 서명한다', async (t) => {
  // 서명하는 곳을 센다. ssh2의 키는 모두 같은 prototype을 쓴다
  const prototype = Object.getPrototypeOf(ssh2.utils.parseKey(makeKey().private)) as { sign: (...args: unknown[]) => unknown }
  const original = prototype.sign
  // 서버의 호스트 키(ED25519)도 같은 함수로 서명해서, RSA만 센다
  let signs = 0
  t.mock.method(prototype, 'sign', function (this: { type: string }, ...args: unknown[]) {
    if (this.type === 'ssh-rsa') signs++
    return original.apply(this, args)
  })
  const key = makeKey('rsa', 2048)
  const server = await loginServer(t, HOST, { publicKeys: [key], pkOk: 500 })
  await begin(server.port, HOST, { ...keyAuth, path: key.path }).done
  assert.equal(signs, 1)
})

/** 키 하나를 담은 진짜 ssh-agent */
async function realAgent(t: TestContext, key: KeyFile): Promise<string> {
  const dir = tempDir()
  const socket = join(dir, 'a.sock')
  const agent = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' })
  const exited = new Promise((resolve) => agent.once('exit', resolve))
  t.after(async () => {
    agent.kill()
    await exited
    rmSync(dir, { recursive: true, force: true })
  })
  for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(20)
  execFileSync('ssh-add', ['-q', key.path], { env: { PATH: process.env['PATH'], SSH_AUTH_SOCK: socket }, stdio: 'ignore' })
  return socket
}

test('PK_OK를 되풀이해도 agent의 키는 키마다 한 번만 서명한다', { skip }, async (t) => {
  const key = makeKey()
  const socket = await realAgent(t, key)
  // agent에게 가는 부탁을 센다
  const original = ssh2.OpenSSHAgent.prototype.sign as (...args: unknown[]) => unknown
  let signs = 0
  t.mock.method(ssh2.OpenSSHAgent.prototype, 'sign', function (this: unknown, ...args: unknown[]) {
    signs++
    return original.apply(this, args)
  })
  const server = await loginServer(t, HOST, { publicKeys: [key], pkOk: 500 })
  await begin(server.port, HOST, { kind: 'agent' }, { agentSocket: () => socket }).done
  await sleep(100)
  assert.equal(signs, 1)
})

test('압축은 쓰지 않는다. zlib만 내미는 서버와는 연결하지 않는다', async (t) => {
  const server = await loginServer(t, HOST, { none: true, compress: ['zlib@openssh.com', 'zlib'] })
  const check = await begin(server.port, HOST, { kind: 'tailscale-ssh' }).done
  assert.equal(states(check), 'ok ok failed skipped skipped')
  assert.equal(check.steps[2]!.detail, '서버와 서로 맞는 암호 방식이 없어요')
})

const encrypted = (type: string, extra: string[] = []): string => {
  const path = join(tempDir(), 'k')
  execFileSync('ssh-keygen', ['-q', '-t', type, ...extra, '-N', PASSPHRASE, '-C', 'x', '-f', path])
  return path
}

test('일꾼에서 푼 키로 서명할 수 있다: ED25519, RSA, ECDSA, PEM', { skip }, async () => {
  for (const path of [encrypted('ed25519'), encrypted('rsa', ['-b', '2048']), encrypted('ecdsa'), encrypted('rsa', ['-b', '2048', '-m', 'PEM'])]) {
    const loaded = await loadKey(path, '/', PASSPHRASE)
    assert.ok(loaded.ok, path)
    const { key } = loaded.value
    const data = Buffer.from('sign me')
    const hash = key.type === 'ssh-rsa' ? 'sha512' : undefined
    const signature = key.sign(data, hash)
    assert.ok(Buffer.isBuffer(signature) && key.verify(data, signature, hash), path)
    const wrong = await loadKey(path, '/', 'nope')
    assert.equal(!wrong.ok && wrong.code, 'wrong-passphrase')
  }
})

test('푸는 동안 main은 멈추지 않고, 취소하면 바로 돌아온다', { skip }, async () => {
  const path = encrypted('ed25519', ['-a', String(kdfRoundsMax)])
  let ticks = 0
  const timer = setInterval(() => ticks++, 10)
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 300)
  const started = performance.now()
  const result = await unlockKey(readFileSync(path), PASSPHRASE, controller.signal)
  clearInterval(timer)
  assert.deepEqual(result, { ok: false, reason: 'stopped' })
  assert.ok(performance.now() - started < 1500)
  assert.ok(ticks > 10, String(ticks))
})

test('푸는 횟수가 상한보다 많으면 풀지 않고 까닭을 말한다', { skip }, async () => {
  const path = encrypted('ed25519', ['-a', String(kdfRoundsMax + 1)])
  const started = performance.now()
  for (const result of [await loadKey(path, '/', PASSPHRASE), await inspectKey(path, '/')]) {
    assert.equal(!result.ok && result.code, 'unsupported')
    assert.match((result as { message: string }).message, /횟수\(501\)가 500보다 많아서/)
  }
  assert.ok(performance.now() - started < 1000)
})

test('비밀번호는 버퍼로 넘기고 답이 오면 0으로 덮는다. 개인 키는 놓는다', async (t) => {
  const key = makeKey()
  const server = await loginServer(t, HOST, { password: PASSWORD, publicKeys: [key] })
  const login = async (want: 'password' | 'publickey', credential: Credential) => {
    const socket = connect(server.port, '127.0.0.1')
    await new Promise((resolve) => socket.once('connect', resolve))
    const opened = await openVerified({ socket, username: 'u', algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(3000) })
    assert.ok(opened.ok)
    const result = await opened.connection.login({ want, provide: async () => credential, signal: AbortSignal.timeout(3000) })
    assert.equal(result.ok, true)
    opened.connection.close()
  }
  let sent: Buffer | undefined
  const original = ssh2.Client.prototype.connect
  t.mock.method(ssh2.Client.prototype, 'connect', function (this: ssh2.Client, config: any) {
    const handler = config.authHandler
    config.authHandler = (left: unknown, partial: unknown, next: (auth: any) => void) =>
      handler(left, partial, (auth: any) => {
        if (auth.type === 'password') sent = auth.password
        next(auth)
      })
    return original.call(this, config)
  })
  const password: Credential = { type: 'password', password: PASSWORD }
  await login('password', password)
  assert.ok(Buffer.isBuffer(sent) && sent.length > 0 && sent.every((byte) => byte === 0))
  assert.equal(password.password, '')

  const parsed = ssh2.utils.parseKey(key.private) as ssh2.ParsedKey
  await login('publickey', { type: 'publickey', key: parsed })
  assert.equal(parsed.getPrivatePEM(), null)
})

test('배너 주소는 한 번만 알리고, 모르는 모양의 주소는 열지 않고 터미널을 안내한다', async (t) => {
  const many = await loginServer(t, HOST, {
    onNone: (context, connection) => {
      for (let i = 0; i < 200; i++) sendBanner(connection, `visit https://login.tailscale.com/a/n${i}\n`)
      setTimeout(() => context.accept(), 200).unref()
      return true
    }
  })
  const run = begin(many.port, HOST, { kind: 'tailscale-ssh' })
  assert.equal(states(await run.done), LOGGED)
  const urls = run.seen.flatMap((c) => authStep(c).loginUrl ?? [])
  assert.deepEqual(urls, ['https://login.tailscale.com/a/n0'])

  const other = await loginServer(t, HOST, {
    onNone: (context, connection) => {
      sendBanner(connection, 'https://login.tailscale.com/admin/machines/new\n')
      setTimeout(() => context.reject([], true), 50).unref()
      return true
    }
  })
  const unknown = begin(other.port, HOST, { kind: 'tailscale-ssh' })
  const check = await unknown.done
  assert.deepEqual([states(check), authStep(check).detail, authStep(check).hints], [DENIED, UNKNOWN_LOGIN_LINK.detail, UNKNOWN_LOGIN_LINK.hints])
  assert.ok(unknown.seen.every((c) => !authStep(c).loginUrl))
})

test('로그인하는 동안 서버가 다른 호스트 키를 내밀면 지문 때문에 막았다고 한다', async (t) => {
  const other = ssh2.utils.parseKey(makeKey().private) as ssh2.ParsedKey
  const server = await loginServer(t, HOST, {
    onNone: (_context, connection) => {
      const inner = connection as unknown as { _protocol: { _hostKeys: Record<string, unknown> }; rekey(): void }
      inner._protocol._hostKeys['ssh-ed25519'] = other
      inner.rekey()
      return true
    }
  })
  const run = begin(server.port, HOST, { kind: 'tailscale-ssh' })
  const check = await run.done
  assert.deepEqual([states(check), authStep(check).detail], [DENIED, CHANGED_DURING_LOGIN])
  assert.equal(authStep(check).blocked, 'changed-while-trusting')
  assert.equal(run.blocked(), 'changed-while-trusting')
  assert.deepEqual(authStep(check).hints, BLOCKED['changed-while-trusting'].hints)
})

test('서버 정보를 읽는 동안 서버가 다른 호스트 키를 내밀면 통과가 아니라 막은 것이다', async (t) => {
  const other = ssh2.utils.parseKey(makeKey().private) as ssh2.ParsedKey
  let inner: { _protocol: { _hostKeys: Record<string, unknown> }; rekey(): void }
  const server = await loginServer(t, HOST, {
    none: true,
    onConnection: (connection) => (inner = connection as unknown as typeof inner),
    exec: () => {
      inner._protocol._hostKeys['ssh-ed25519'] = other
      inner.rekey()
    }
  })
  const run = begin(server.port, HOST, { kind: 'tailscale-ssh' })
  const check = await run.done
  assert.deepEqual([check.result, states(check), check.steps[4]!.detail], ['failed', 'ok ok ok ok failed', CHANGED_DURING_FACTS])
  assert.equal(run.blocked(), 'changed-while-trusting')
  assert.equal(check.hostKey, undefined)
})

test('틀린 키 암호를 확인하는 동안을 알리고, 다시 묻고, 맞으면 로그인한다', { skip }, async (t) => {
  const path = encrypted('ed25519')
  const [type, blob] = readFileSync(`${path}.pub`, 'utf8').split(' ')
  const server = await loginServer(t, HOST, { publicKeys: [{ path, private: Buffer.from(`${type} ${blob}`), blob: Buffer.from(blob!, 'base64'), line: `${type} ${blob}` } as KeyFile] })
  const vault = secrets({})
  const run = begin(server.port, HOST, { ...keyAuth, path }, { secrets: vault.source, home: () => makeHome(`[127.0.0.1]:${server.port} ${HOST.line}\n`) })
  assert.equal((await run.done).result, 'needs-secret')
  const wrong = await run.answer('nope', false)!
  assert.deepEqual([authStep(wrong).state, authStep(wrong).retry], ['needs-secret', true])
  assert.ok(run.seen.some((c) => authStep(c).detail === '키 암호를 확인하는 중이에요' && c.result === 'running'))
  assert.equal(states(await run.answer(PASSPHRASE, false)!), LOGGED)
})

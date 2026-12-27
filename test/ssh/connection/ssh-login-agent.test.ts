// ssh-agent 로그인. 임시 소켓에 따로 띄운 ssh-agent와 가짜 agent만 쓴다. 사용자의 agent는 건드리지 않는다
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { defaultAgentSocket } from '../../../src/main/ssh/connection/agent'
import { loginFailure } from '../../../src/main/ssh/check/reasons'
import { handles } from '../../helpers/net'
import { fakeAgent } from '../../helpers/fake-agent'
import { until } from '../../helpers/pool'
import { authStep, begin, DENIED, LOGGED, loginServer, states } from '../../helpers/ssh-auth'
import { makeKey, type KeyFile } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'

const HOST = makeKey()
const agentAuth = { kind: 'agent' } as const
const skip = process.platform === 'win32'

async function realAgent(t: TestContext, keys: KeyFile[]): Promise<string> {
  const socket = join(tempDir(), 'a.sock')
  const child = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  t.after(async () => {
    child.kill()
    await exited
  })
  for (let i = 0; i < 100 && !existsSync(socket); i++) await sleep(20)
  for (const key of keys) execFileSync('ssh-add', ['-q', key.path], { env: { PATH: process.env['PATH'], SSH_AUTH_SOCK: socket }, stdio: 'ignore' })
  return socket
}

test('기본 ssh-agent 소켓', () => {
  assert.equal(defaultAgentSocket('mac', { SSH_AUTH_SOCK: '/tmp/x' }), '/tmp/x')
  assert.equal(defaultAgentSocket('linux', {}), undefined)
  assert.equal(defaultAgentSocket('windows', {}), '\\\\.\\pipe\\openssh-ssh-agent')
})

test('진짜 ssh-agent: ED25519, RSA(SHA-2), ECDSA로 로그인하고 연결을 닫는다', { skip }, async (t) => {
  for (const key of [makeKey(), makeKey('rsa', 3072), makeKey('ecdsa', 256)]) {
    const socket = await realAgent(t, [key])
    const server = await loginServer(t, HOST, { publicKeys: [key] })
    const before = handles()
    const check = await begin(server.port, HOST, agentAuth, { agentSocket: () => socket }).done
    assert.equal(states(check), LOGGED)
    await until(() => server.sockets.size === 0 && handles() <= before, '남은 연결과 타이머')
  }
})

test('ssh-agent가 없음, 빈 agent, 따로 정한 agent, 서버에 없는 키', { skip }, async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [makeKey()] })
  const run = async (socket: string | undefined, auth: Parameters<typeof begin>[2] = agentAuth) =>
    authStep(await begin(server.port, HOST, auth, { agentSocket: () => socket }).done).detail
  assert.equal(await run(undefined), 'ssh-agent를 찾지 못했어요')
  assert.equal(await run('/nonexistent/agent.sock'), 'ssh-agent를 찾지 못했어요')
  assert.equal(await run(await realAgent(t, [])), 'ssh-agent에 등록된 키가 없어요')
  const socket = await realAgent(t, [makeKey()])
  assert.equal(await run(socket), '서버가 ssh-agent의 키를 받아주지 않았어요')
  assert.equal(await run(socket, { kind: 'agent', identityAgent: '~/.1password/agent.sock' }), '1Password의 SSH agent에 연결하지 못했어요')
})

test('답 없는 agent와 서명하지 않는 agent에 매달리지 않는다', async (t) => {
  const key = makeKey()
  const server = await loginServer(t, HOST, { publicKeys: [key] })
  const cases = [
    ['mute', 'ssh-agent가 응답하지 않아요'],
    ['stall-sign', 'ssh-agent가 응답하지 않아요'],
    ['refuse', 'ssh-agent가 서명하지 않았어요']
  ] as const
  for (const [mode, detail] of cases) {
    const agent = await fakeAgent(t, mode, key)
    const check = await begin(server.port, HOST, agentAuth, { agentSocket: () => agent.path, timeoutSec: 1 }).done
    assert.deepEqual([states(check), authStep(check).detail], [DENIED, detail], mode)
    await until(() => agent.sockets.size === 0 && server.sockets.size === 0, `${mode}: 남은 연결`)
  }
})

test('agent의 키를 쓰는 중에 끊긴 것은 이유 번호로 가른다', { skip }, async (t) => {
  const socket = await realAgent(t, [makeKey()])
  // 2는 OpenSSH가 MaxAuthTries를 넘겼을 때 쓰는 번호. 12(접속이 너무 많음)는 다른 일이다
  for (const [reason, detail] of [[2, '로그인을 너무 여러 번 시도했다며 서버가 연결을 끊었어요'], [12, '로그인하는 동안 서버가 연결을 끊었어요']] as const) {
    const server = await loginServer(t, HOST, { disconnectOnKey: reason })
    const check = await begin(server.port, HOST, agentAuth, { agentSocket: () => socket }).done
    assert.deepEqual([states(check), authStep(check).detail], [DENIED, detail], String(reason))
  }
})

test('agent의 키가 통해도 "더 필요하다"면 지원하지 않는다고 말하고 다음 키를 보내지 않는다', { skip }, async (t) => {
  const keys = [makeKey(), makeKey()]
  const socket = await realAgent(t, keys)
  const server = await loginServer(t, HOST, { publicKeys: keys, partial: true })
  const check = await begin(server.port, HOST, agentAuth, { agentSocket: () => socket }).done
  assert.deepEqual([states(check), authStep(check).detail], [DENIED, loginFailure('partial', [], { kind: 'agent', seconds: 5 }).detail])
  // none, 첫 키를 받는지 묻기, 서명
  assert.deepEqual(server.methods(), ['none', 'publickey', 'publickey'])
})

test('답 없는 agent를 기다리는 중에 취소', async (t) => {
  const agent = await fakeAgent(t, 'mute')
  const server = await loginServer(t, HOST, {})
  const run = begin(server.port, HOST, agentAuth, { agentSocket: () => agent.path })
  await sleep(200)
  run.cancel()
  assert.equal((await run.done).result, 'cancelled')
  await until(() => agent.sockets.size === 0 && server.sockets.size === 0 && handles() === 0, '남은 연결과 타이머')
})

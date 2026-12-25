// 따로 정한 agent(1Password 등)와 공개키로 고르는 키. 임시 폴더의 가짜 agent만 쓴다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { readPublicKey } from '../../../src/main/keys/publicKey'
import { prepareAgent, type AgentRequest } from '../../../src/main/ssh/check/agentLogin'
import { checkAgentSocket } from '../../../src/main/ssh/connection/agentSocket'
import { platform, usePlatform } from '../../../src/main/system/platform'
import { countingAgent } from '../../helpers/fake-agent'
import { authStep, begin, DENIED, LOGGED, loginServer, states } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'
import { tempDir, unixModes } from '../../helpers/temp'

const skip = process.platform === 'win32'
const HOST = makeKey()

test('agent의 경로: 내 소켓(링크 포함)만. 파일, FIFO, 폴더, 남의 소켓, 상대 경로는 붙지 않는다', { skip }, async (t) => {
  const home = tempDir()
  const agent = await countingAgent(t, [], join(home, 'a.sock'))
  const me = process.getuid!()
  writeFileSync(join(home, 'file'), '')
  execFileSync('mkfifo', [join(home, 'fifo')])
  mkdirSync(join(home, 'dir'))
  symlinkSync(agent.path, join(home, 'link'))
  symlinkSync(join(home, 'file'), join(home, 'to-file'))
  const of = (path: string, uid = me) => {
    const result = checkAgentSocket(path, home, uid)
    return result.ok ? result.path : result.reason
  }
  assert.deepEqual([of(agent.path), of('~/a.sock'), of('~/link')], [agent.path, agent.path, join(home, 'link')])
  for (const bad of ['~/file', '~/fifo', '~/dir', '~/to-file', 'a.sock', '']) assert.equal(of(bad), 'unsafe', bad)
  assert.equal(of('~/none'), 'missing')
  // 다른 사용자인 척: 내 소켓이 남의 것이 된다. root가 만든 것은 누구에게나 된다
  if (me !== 0) assert.equal(of(agent.path, me + 1), 'unsafe')
})

test('Windows는 \\\\.\\pipe\\ 이름만', () => {
  const restore = usePlatform('win32')
  try {
    const ok = (path: string) => checkAgentSocket(path, 'C:\\Users\\me').ok
    assert.deepEqual([ok('\\\\.\\pipe\\openssh-ssh-agent'), ok('//./pipe/openssh-ssh-agent')], [true, true])
    for (const bad of ['C:\\a.sock', '\\\\server\\pipe\\x', '\\\\.\\pipe\\', '\\\\.\\pipe\\a\\..\\b', '~/a.sock']) assert.equal(ok(bad), false, bad)
  } finally {
    restore()
  }
})

test('공개키 파일: 보통 파일의 공개키만', async () => {
  const home = tempDir()
  const key = makeKey()
  writeFileSync(join(home, 'k.pub'), `${key.line} someone\n`)
  writeFileSync(join(home, 'private'), key.private)
  writeFileSync(join(home, 'big'), `${key.line} ${'x'.repeat(20_000)}`)
  writeFileSync(join(home, 'junk'), 'hello')
  // Windows에는 mkfifo가 없다
  if (unixModes) execFileSync('mkfifo', [join(home, 'fifo')])
  const found = await readPublicKey('~/k.pub', home)
  assert.ok(found.ok && found.value.equals(key.blob))
  for (const [name, code] of [['private', 'not-public-key'], ['big', 'not-public-key'], ['junk', 'not-public-key'], ...(unixModes ? [['fifo', 'not-public-key']] : []), ['none', 'not-found']] as [string, string][]) {
    const result = await readPublicKey(`~/${name}`, home)
    assert.equal(!result.ok && result.code, code, name)
  }
})

async function prepare(more: Partial<AgentRequest>) {
  const closers: (() => void)[] = []
  let asked = 0
  const result = await prepareAgent({
    os: platform().os,
    home: tempDir(),
    defaultSocket: () => (asked++, undefined),
    signal: AbortSignal.timeout(2000),
    keep: (close) => closers.push(close),
    ...more
  })
  closers.forEach((close) => close())
  return { result, asked, detail: 'failure' in result ? result.failure.detail : undefined }
}

test('공개키를 적으면 그 키만 내민다. 없으면 "agent에 이 키가 없어요"', async (t) => {
  const [a, b, c] = [makeKey(), makeKey(), makeKey()]
  const agent = await countingAgent(t, [a, b])
  const only = await prepare({ identityAgent: agent.path, publicKey: `${b.path}.pub` })
  assert.ok('agent' in only.result)
  const offered = await new Promise<Buffer[]>((resolve) =>
    (only.result as { agent: import('../../../src/main/ssh/connection/agent').LoginAgent }).agent.getIdentities((_error, keys) =>
      resolve((keys as import('ssh2').ParsedKey[]).map((k) => k.getPublicSSH()))
    )
  )
  assert.deepEqual(offered, [b.blob])
  const none = await prepare({ identityAgent: agent.path, publicKey: `${c.path}.pub` })
  assert.equal(none.detail, `agent에 이 키가 없어요 · ${c.path}.pub`)
})

test('따로 정한 agent가 안 되면 이유를 가려 말하고 기본 agent로 대신하지 않는다', { skip }, async (t) => {
  const home = tempDir()
  mkdirSync(join(home, '.1password'))
  await countingAgent(t, [], join(home, 'empty.sock'))
  writeFileSync(join(home, 'file'), '')
  const of = async (identityAgent: string) => {
    const { detail, asked, result } = await prepare({ identityAgent, home })
    assert.equal(asked, 0)
    return [detail, 'failure' in result ? result.failure.todo?.[0] : undefined]
  }
  assert.deepEqual(await of('~/none.sock'), ['적어 둔 ssh-agent의 소켓이 없어요 · ~/none.sock', undefined])
  assert.deepEqual(await of('~/empty.sock'), ['적어 둔 ssh-agent에 등록된 키가 없어요 · ~/empty.sock', undefined])
  assert.deepEqual(await of('~/file'), ['적어 둔 ssh-agent의 경로는 쓸 수 없어요 · ~/file', undefined])
  assert.deepEqual(await of('~/.1password/agent.sock'), ['1Password의 SSH agent에 연결하지 못했어요', '1Password 설정의 개발자 메뉴에서 SSH agent를 켜 주세요'])
})

test('따로 정한 agent로 로그인한다. 거절과 답 없음은 그 agent의 말로', async (t) => {
  const key = makeKey()
  const agent = await countingAgent(t, [key])
  const server = await loginServer(t, HOST, { publicKeys: [key] })
  const run = () =>
    begin(server.port, HOST, { kind: 'agent', identityAgent: agent.path }, { agentSocket: () => '/nonexistent', timeoutSec: 1 }).done
  assert.equal(states(await run()), LOGGED)
  for (const [mode, detail] of [['refuse', '적어 둔 ssh-agent가 서명하지 않았어요'], ['stall', '적어 둔 ssh-agent가 응답하지 않아요']] as const) {
    agent.mode = mode
    const check = await run()
    assert.deepEqual([states(check), authStep(check).detail], [DENIED, `${detail} · ${agent.path}`])
  }
  assert.equal(agent.signs, 3)
  await sleep(60)
  assert.equal(server.sockets.size, 0)
})

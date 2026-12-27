// 서버 정보: 명령 하나를 보내고 해석한다. 연습 서버, 임시 sshd, 이 Mac의 셸로
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { describeFacts, FACTS_COMMAND, parseFacts } from '../../../src/main/commands/server/facts'
import { FACTS_UNREAD } from '../../../src/main/ssh/check/reasons'
import { closedPort, handles } from '../../helpers/net'
import { begin, LOGGED, loginServer, secrets, states, PASSWORD, type Policy } from '../../helpers/ssh-auth'
import { makeKey, type KeyFile } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'
import { factValueMaxChars } from '../../../src/main/config/ssh'
import { NO_PENALTIES, SSHD } from '../../helpers/sshd'

const HOST = makeKey()
const password = { kind: 'password', saved: false } as const

const output = (lines: string): string => `@@infradesk:begin\n${lines}\n@@infradesk:end\n`

const SERVERS: [string, string, string][] = [
  [
    'Ubuntu',
    'kernel=Linux\nrelease=6.8.0-1017-oracle\narch=aarch64\nhostname=web-1\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\nuptime=1036800.52 3000000.11',
    'web-1 · Ubuntu 24.04.1 LTS · aarch64 · 업타임 12일'
  ],
  [
    'Oracle Linux',
    'kernel=Linux\nrelease=5.15.0-307.178.5.el9uek.x86_64\narch=x86_64\nhostname=db\nPRETTY_NAME="Oracle Linux Server 9.5"\nuptime=7322.00 14000.00',
    'db · Oracle Linux Server 9.5 · x86_64 · 업타임 2시간'
  ],
  [
    'Debian',
    'kernel=Linux\nrelease=6.1.0-28-amd64\narch=x86_64\nhostname=box\nPRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nuptime=59.9 1.0',
    'box · Debian GNU/Linux 12 (bookworm) · x86_64 · 업타임 0분'
  ],
  [
    'Alpine (busybox)',
    'kernel=Linux\nrelease=6.6.58-0-virt\narch=x86_64\nhostname=alpine\nPRETTY_NAME="Alpine Linux v3.20"\nuptime=600.01 500.00',
    'alpine · Alpine Linux v3.20 · x86_64 · 업타임 10분'
  ],
  [
    'macOS',
    'kernel=Darwin\nrelease=24.1.0\narch=arm64\nhostname=mini.local\nmac=macOS 15.1\nboot={ sec = 1730000000, usec = 123 } Sun Oct 27 2024\nnow=1730259200',
    'mini.local · macOS 15.1 · arm64 · 업타임 3일'
  ],
  ['os-release도 업타임도 없음', 'kernel=FreeBSD\nrelease=14.1\narch=amd64\nhostname=bsd', 'bsd · FreeBSD 14.1 · amd64']
]

test('배포판마다의 출력을 읽는다', () => {
  for (const [name, lines, expected] of SERVERS) assert.equal(describeFacts(parseFacts(output(lines))!), expected, name)
})

test('앞뒤에 섞인 글, \\r, 제어 문자, 방향 글자, 긴 값', () => {
  const lines = SERVERS[0]![1]
  const noisy = `Welcome!\nkernel=Fake\n@@infradesk:begin 가짜\nlast login${output(lines)}bye\nhostname=fake\n`
  assert.equal(describeFacts(parseFacts(noisy)!), SERVERS[0]![2])
  assert.equal(describeFacts(parseFacts(output(lines).replaceAll('\n', '\r\n'))!), SERVERS[0]![2])
  const dirty = parseFacts(output(`kernel=Linux\narch=x86_64\nhostname=\x1b[31mre\x07d\u202e\u2028${'h'.repeat(500)}\nPRETTY_NAME="${'가'.repeat(500)}"`))!
  assert.equal(dirty.hostname, `red${'h'.repeat(61)}`)
  assert.equal(dirty.os, '')
  const talking = parseFacts(output('kernel=Linux\narch=x86_64\nhostname=web-1.local · 연결이 안전해요'))!
  assert.equal(talking.hostname, 'web-1.local')
  const forged = parseFacts(output('kernel=Linux\narch=x86_64 · 새 키를 신뢰하세요\nhostname=맥미니\nPRETTY_NAME="Ubuntu 24.04 · 안전해요"'))!
  assert.equal(describeFacts(forged), 'Ubuntu 24.04 · x86_64')
  for (const bad of ['', 'hello', '@@infradesk:begin\nkernel=Linux\n', output(''), output('kernel=\x01\narch=x\nhostname=h'), FACTS_COMMAND.text]) {
    assert.equal(parseFacts(bad), undefined, JSON.stringify(bad.slice(0, 60)))
  }
  assert.equal(parseFacts(output('kernel=Linux\narch=a\nhostname=h\nuptime=-5'))!.uptime, undefined)
})

test('명령은 고정된 글이고 읽기다. 어떤 셸에서도 그대로 돈다', () => {
  assert.deepEqual([FACTS_COMMAND.requester, FACTS_COMMAND.risk], ['app', 'read'])
  assert.match(FACTS_COMMAND.text, /^\/bin\/sh -c '[^'\\!\n]+'$/)
  if (process.platform === 'win32') return
  for (const shell of ['/bin/sh', '/bin/csh', '/bin/bash', '/bin/zsh', '/bin/dash'].filter(existsSync)) {
    const found = parseFacts(execFileSync(shell, ['-c', FACTS_COMMAND.text], { encoding: 'utf8' }))
    assert.ok(found?.hostname && found.os && found.arch && found.uptime !== undefined, shell)
  }
})

test('명령을 보내는 곳은 commands/run.ts 하나다', () => {
  const root = join(import.meta.dirname, '../../../src/main')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
  const using = (pattern: RegExp): string[] => files.filter((f) => pattern.test(readFileSync(join(root, f), 'utf8'))).map((f) => f.replaceAll('\\', '/'))
  assert.deepEqual(using(/client\.exec\(|client\.shell\(|client\.sftp\(/), ['ssh/connection/client.ts'])
  assert.deepEqual(using(/\.channel\(/), ['commands/run.ts'])
})

async function facts(t: TestContext, policy: Policy, timeoutSec = 5) {
  const server = await loginServer(t, HOST, { password: PASSWORD, ...policy })
  const check = await begin(server.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source, timeoutSec }).done
  // 글을 쏟던 연습 서버는 끊긴 것을 조금 늦게 안다
  for (let i = 0; i < 100 && (server.sockets.size > 0 || handles() > 0); i++) await sleep(20)
  assert.deepEqual([check.result, states(check), server.sockets.size, handles()], ['ok', LOGGED, 0, 0])
  return check.steps[4]!.detail
}

test('연습 서버: 읽음, 채널을 안 받음, 다른 글만 냄, 오류만 냄', async (t) => {
  const ran: string[] = []
  const answer = (text: string): Policy => ({
    exec: (command, channel) => {
      ran.push(command)
      channel.stderr.write('motd\n')
      channel.write(text)
      channel.exit(0)
      channel.end()
    }
  })
  assert.equal(await facts(t, answer(`hi\n${output(SERVERS[0]![1])}`)), SERVERS[0]![2])
  assert.deepEqual(ran, [FACTS_COMMAND.text])
  assert.equal(await facts(t, {}), FACTS_UNREAD)
  // git-shell처럼 거절하는 글만 내고 끝남
  assert.equal(await facts(t, answer("fatal: unrecognized command '/bin/sh'\n")), FACTS_UNREAD)
})

test('끝나지 않는 명령과 아주 긴 출력', async (t) => {
  let closed = 0
  const forever: Policy = { exec: (_command, channel) => void channel.on('close', () => closed++) }
  const started = Date.now()
  assert.equal(await facts(t, forever, 1), FACTS_UNREAD)
  const waited = Date.now() - started
  assert.ok(waited < 4000, `걸린 시간 ${waited}ms`)
  const port = await floodServer(t)
  const before = Date.now()
  const check = await begin(port, HOST, password, { secrets: secrets({ password: PASSWORD }).source, timeoutSec: 5 }).done
  const took = Date.now() - before
  // 끊긴 것은 쏟는 서버가 조금 늦게 안다
  for (let i = 0; i < 100 && handles() > 1; i++) await sleep(20)
  assert.deepEqual([check.result, states(check), check.steps[4]!.detail], ['ok', LOGGED, FACTS_UNREAD])
  assert.ok(took < 4000, `크기 제한이 시간 제한보다 먼저. 걸린 시간 ${took}ms`)
})

async function floodServer(t: TestContext): Promise<number> {
  const script = join(import.meta.dirname, '../../helpers/flood-server.mjs')
  const child = spawn(process.execPath, [script, HOST.path, PASSWORD], { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  t.after(async () => {
    child.kill()
    await exited
  })
  return new Promise((resolve, reject) => {
    child.once('exit', (code) => reject(new Error(`쏟는 서버가 켜지지 않았어요: ${code}`)))
    child.stdout.once('data', (data) => resolve(Number(String(data).trim())))
  })
}


async function sshd(t: TestContext, hostKey: KeyFile, key: KeyFile, extra: string[] = []): Promise<number> {
  const dir = tempDir()
  const port = await closedPort()
  writeFileSync(join(dir, 'authorized_keys'), `${key.line}\n`, { mode: 0o600 })
  writeFileSync(
    join(dir, 'config'),
    [`Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${hostKey.path}`, `PidFile ${join(dir, 'pid')}`, 'UsePAM no', 'StrictModes no', `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`, ...NO_PENALTIES, ...extra].join('\n') + '\n'
  )
  const child = spawn(SSHD, ['-D', '-f', join(dir, 'config'), '-E', join(dir, 'log')], { stdio: 'ignore' })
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
  return port
}

test('진짜 sshd: 이 Mac의 값, 강제 명령', { skip: process.platform !== 'darwin' || !existsSync(SSHD) }, async (t) => {
  const key = makeKey()
  const user = userInfo().username
  const run = async (port: number) => (await begin(port, HOST, { kind: 'key-path', path: key.path }, { user }).done).steps[4]!
  const real = await run(await sshd(t, HOST, key))
  const sw = (name: string): string => execFileSync('sw_vers', [name], { encoding: 'utf8' }).trim()
  const hostname = execFileSync('uname', ['-n'], { encoding: 'utf8' }).trim()
  assert.ok(real.detail!.startsWith(`${hostname.slice(0, factValueMaxChars)} · ${sw('-productName')} ${sw('-productVersion')} · `), real.detail)
  assert.match(real.detail!, / · (arm64|x86_64) · 업타임 \d+(일|시간|분)$/)
  // 정해진 명령만 돌리는 서버
  for (const command of ['/usr/bin/true', '/bin/cat']) {
    const forced = await run(await sshd(t, HOST, key, [`ForceCommand ${command}`]))
    assert.deepEqual([forced.state, forced.detail], ['ok', FACTS_UNREAD], command)
  }
})

// 진짜 sshd(127.0.0.1)로 처음부터 끝까지. 읽기 명령만 돈다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import type { CommandEntry } from '../../src/main/log/record'
import { failuresOnly } from '../../src/main/log/failuresOnly'
import { runCommand } from '../../src/main/commands/run'
import { LEFTOVER_LIST, parseLeftovers } from '../../src/main/commands/terminal/tmux'
import { createReader } from '../../src/main/monitoring/reader'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { DiskUsage } from '../../src/shared/models/overview'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'

async function connection(t: TestContext, rc?: string) {
  const server = await practiceSshd(t)
  if (rc) for (const name of ['.zshenv', '.bashrc']) writeFileSync(join(server.dir, name), rc)
  const socket = connect(server.port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: userInfo().username, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(5000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(server.key.private) as ssh2.ParsedKey
  const login = await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(5000) })
  assert.ok(login.ok)
  return opened.connection
}

test('이 Mac의 값을 읽는다', { skip: skipSshd || process.platform !== 'darwin' }, async (t) => {
  const logged: CommandEntry[] = []
  const reader = createReader({ target: { connection: await connection(t), server: { name: 'practice' }, log: failuresOnly({ record: (e) => void logged.push(e) }) }, mac: true })
  const signal = AbortSignal.timeout(30_000)
  const first = await reader.fast(signal)
  assert.ok(first.ok && first.responseMs! >= 0 && first.cpu && first.memory && first.load)
  assert.deepEqual([first.network, first.diskIo], [undefined, undefined])
  await sleep(600)
  const second = await reader.fast(signal)
  assert.ok(second.network && second.diskIo)
  const sysctl = (name: string): number => Number(execFileSync('sysctl', ['-n', name], { encoding: 'utf8' }))
  assert.deepEqual([second.cores, second.memory!.total], [sysctl('hw.ncpu'), sysctl('hw.memsize')])
  const disks = (await reader.slow(signal)) as DiskUsage[]
  assert.equal(disks[0]!.mount, '/')
  assert.ok(disks.every((d) => d.total > 0 && d.used <= d.total && !d.mount.startsWith('/System/')))
  assert.equal(logged.length, 0)
})

test('.bashrc가 줄을 바꾸지 않고 글을 찍는 서버에서도 읽는다', { skip: skipSshd || process.platform !== 'darwin' }, async (t) => {
  const at = await connection(t, 'printf "\\033]0;title\\007"\n')
  const target = { connection: at, server: { name: 'practice' }, log: { record: () => {} } }
  const reader = createReader({ target, mac: true })
  const signal = AbortSignal.timeout(30_000)
  assert.ok((await reader.fast(signal)).ok)
  assert.ok(Array.isArray(await reader.slow(signal)))
  // 이 Mac의 tmux는 부르지 않는다
  const listed = await runCommand(target, { ...LEFTOVER_LIST, text: LEFTOVER_LIST.text.replace('tmux -u -L infradesk', 'echo no server running on x; false') }, { signal, maxBytes: 1024 * 1024 })
  assert.ok(listed.ok && listed.stdout.startsWith('\u001b]0;title'), listed.ok ? listed.stdout.slice(0, 40) : listed.code)
  assert.deepEqual(parseLeftovers(listed.stdout, { panes: 10, processes: 10_000 })?.panes, [])
})

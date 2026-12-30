// 진짜 sshd(127.0.0.1)로 처음부터 끝까지. 읽기 명령만 돈다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import type { CommandEntry } from '../../src/main/log/record'
import { failuresOnly } from '../../src/main/log/failuresOnly'
import { createReader } from '../../src/main/monitoring/reader'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { DiskUsage } from '../../src/shared/models/overview'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'

async function connection(t: TestContext) {
  const server = await practiceSshd(t)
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

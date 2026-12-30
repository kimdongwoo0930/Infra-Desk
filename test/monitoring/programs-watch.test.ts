// 많이 쓰는 프로그램을 읽는 때: 진짜 sshd(127.0.0.1)에 가짜 /proc를 읽힌다. 보고 있을 때만, sudo 없이
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import ssh2 from 'ssh2'
import type { CommandEntry } from '../../src/main/log/record'
import { createProgramsWatch } from '../../src/main/monitoring/programs/watch'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { Server } from '../../src/shared/models/server'
import { fakeProc } from '../helpers/fake-proc'
import { until } from '../helpers/pool'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'

const skip = skipSshd || process.platform === 'win32'

test('두 번 읽어 CPU를 내고, 계정은 처음 보는 것만 묻고, 안 보면 읽지 않는다', { skip }, async (t) => {
  const server = await practiceSshd(t)
  const socket = connect(server.port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: userInfo().username, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(5000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(server.key.private) as ssh2.ParsedKey
  assert.ok((await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(5000) })).ok)

  const proc = fakeProc({})
  let total = 1000
  let used = 0
  const write = (): void => {
    writeFileSync(join(proc.dir, 'stat'), `cpu  ${total} 0 0 0 0 0 0 0\n`)
    writeFileSync(join(proc.dir, '100', 'stat'), `100 (python3) R 1 1 1 0 -1 0 0 0 0 0 ${used} 0 0 0 20 0 1 0 50 1000 10 0 0\n`)
  }
  mkdirSync(join(proc.dir, '100'))
  writeFileSync(join(proc.dir, '100', 'status'), 'Uid:\t33\t33\t33\t33\n')
  write()

  const logged: CommandEntry[] = []
  let skew = 0
  const timers: { due: number; work: () => void; live: boolean }[] = []
  const mono = (): number => performance.now() + skew
  let changes = 0
  const watch = createProgramsWatch({
    server: () => ({ id: 'a', name: 'p', host: '127.0.0.1', port: server.port, user: 'u' }) as Server,
    connection: () => opened.connection,
    info: () => ({ os: 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    log: { record: (entry) => void logged.push(entry) },
    changed: () => void changes++,
    everySec: () => 5,
    at: { proc: proc.dir, passwd: proc.passwd },
    clock: {
      now: Date.now,
      mono,
      after(ms, work) {
        const timer = { due: mono() + ms, work, live: true }
        timers.push(timer)
        return () => void (timer.live = false)
      }
    }
  })
  t.after(() => watch.stop())
  async function pass(ms: number): Promise<boolean> {
    skew += ms
    const due = timers.filter((timer) => timer.live && timer.due <= mono())
    if (due.length === 0) return false
    const before = changes
    for (const timer of due) {
      timer.live = false
      timer.work()
    }
    await until(() => changes > before && timers.some((timer) => timer.live), '읽기', 10_000)
    return true
  }
  const row = () => watch.view('a')!.programs!.rows[0]!
  const commands = (): string[] => logged.map((entry) => entry.label)

  assert.equal(await pass(0), false)
  const close = watch.want('a', () => true)
  assert.ok(await pass(0))
  assert.deepEqual([row().name, row().user, row().cpu], ['python3', 'www-data', undefined])
  total += 400
  used += 100
  write()
  // 처음은 곧 한 번 더
  assert.ok(await pass(1000))
  assert.equal(row().cpu, 25)
  total += 400
  write()
  assert.equal(await pass(1000), false)
  assert.ok(await pass(4000))
  assert.equal(row().cpu, 0)
  assert.equal(commands().filter((label) => label === '프로그램의 계정과 서비스 읽기').length, 1)
  assert.ok(logged.every((entry) => entry.requester === 'app' && entry.risk === 'read'))
  close()
  assert.equal(await pass(60_000), false)

  // 다시 열면 CPU를 낼 두 번째 읽기까지 앞의 표를 둔다
  const before = row()
  const seen = changes
  watch.want('a', () => true)
  skew += 1000
  for (const timer of timers.filter((x) => x.live && x.due <= mono())) {
    timer.live = false
    timer.work()
  }
  await until(() => timers.some((x) => x.live), '첫 읽기', 10_000)
  assert.deepEqual([changes, row()], [seen, before])
  total += 400
  used += 200
  write()
  assert.ok(await pass(1000))
  assert.equal(row().cpu, 50)

  // 답이 늦는 서버: 걸린 시간만큼 쉰 뒤에
  skew += 10_000
  for (const timer of timers.filter((x) => x.live && x.due <= mono())) {
    timer.live = false
    timer.work()
    // 읽는 데 6초가 걸린 것으로
    skew += 6000
  }
  await until(() => timers.some((x) => x.live), '늦은 읽기', 10_000)
  assert.ok(timers.find((x) => x.live)!.due - mono() > 5000)
})

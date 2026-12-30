// 서버의 값 읽기를 배포판마다(alpine은 busybox의 grep, stat, 셸). root로 직접 읽은 값과 견준다. 리눅스만.
// 맥은 test/monitoring/sshd.test.ts가 본다. 멈춘 네트워크 드라이브는 컨테이너에서 못 만들어 test/monitoring/commands.test.ts가 가짜로 본다
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import ssh2 from 'ssh2'
import { fastCommand, slowCommand } from '../../src/main/commands/monitoring'
import { runCommand } from '../../src/main/commands/run'
import { parseLinux } from '../../src/main/monitoring/parseLinux'
import { createReader } from '../../src/main/monitoring/reader'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { DiskUsage } from '../../src/shared/models/overview'
import { CONTAINER, linux, root, SERVER_KEY, SERVER_PORT, skip } from './at'

async function ready(t: TestContext) {
  const socket = connect(Number(SERVER_PORT), '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: 'idplain', algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(10_000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(readFileSync(SERVER_KEY!)) as ssh2.ParsedKey
  assert.ok((await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(10_000) })).ok)
  const target = { connection: opened.connection, server: { name: 'distro' }, log: { record: () => {} } }
  return { target, reader: createReader({ target, mac: false }), signal: AbortSignal.timeout(60_000) }
}

const number = (script: string): number => Number(root(script).trim())
const off = skip || !linux

test('빠른 읽기가 root가 직접 읽은 /proc와 맞는다', { skip: off }, async (t) => {
  const { target, signal } = await ready(t)
  const received = () => number(`awk -F'[: ]+' '{ sub(/^ +/, "") } $1 == "eth0" { print $2 }' /proc/net/dev`)
  const before = received()
  const raw = await runCommand(target, fastCommand(false), { signal })
  const after = received()
  assert.ok(raw.ok)
  // 견본으로 쓸 수 있게 남긴다. 시험용 컨테이너의 값뿐이다
  console.log(raw.stdout)
  const got = parseLinux(raw.stdout)!
  assert.equal(got.cores, number('grep -c "^cpu[0-9]" /proc/stat'))
  assert.equal(got.memory!.total, number(`awk '$1 == "MemTotal:" { print $2 }' /proc/meminfo`) * 1024)
  assert.equal(got.swap!.total, number(`awk '$1 == "SwapTotal:" { print $2 }' /proc/meminfo`) * 1024)
  assert.ok(Math.abs(got.uptime! - number(`cut -d' ' -f1 /proc/uptime`)) < 10)
  assert.equal(got.bootId, root('cat /proc/sys/kernel/random/boot_id').trim())
  // 컨테이너의 eth0은 물리 장치가 아니라서 lo만 뺀 것이 온다
  const [rx] = got.net!.get('eth0')!
  assert.ok(rx >= before && rx <= after, `${before} ${rx} ${after}`)
  assert.ok(!got.net!.has('lo'))
  assert.ok(got.disk && got.disk.size > 0 && got.tcp && got.load && got.cpuTicks)
})

test('CPU를 쓰면 오른다', { skip: off }, async (t) => {
  const { reader, signal } = await ready(t)
  const cores = number('grep -c "^cpu[0-9]" /proc/stat')
  await reader.fast(signal)
  const busy = Array.from({ length: cores }, () =>
    promisify(execFile)('docker', ['exec', CONTAINER!, 'timeout', '2', 'sh', '-c', 'while :; do :; done']).catch(() => {})
  )
  await sleep(1800)
  const got = await reader.fast(signal)
  await Promise.all(busy)
  assert.ok(got.cpu && got.cpu.percent > 60, JSON.stringify(got.cpu))
  assert.ok(got.network && got.diskIo, JSON.stringify(got))
})

test('디스크: "/"는 있고, tmpfs는 없고, 두 곳에 붙인 볼륨은 하나', { skip: off }, async (t) => {
  const { target, reader, signal } = await ready(t)
  const raw = await runCommand(target, slowCommand(false), { signal })
  assert.ok(raw.ok)
  console.log(raw.stdout)
  const disks = (await reader.slow(signal)) as DiskUsage[]
  const mounts = disks.map((d) => d.mount)
  const top = disks.find((d) => d.mount === '/')!
  assert.equal(top.total, number('stat -f -c %S /') * number('stat -f -c %b /'))
  assert.ok(top.used > 0 && top.used <= top.total && top.inodes, JSON.stringify(top))
  assert.ok(!mounts.includes('/small') && !mounts.includes('/srv/outer/mnt'), String(mounts))
  assert.equal(mounts.filter((m) => m.startsWith('/srv/bind-')).length, 1, String(mounts))
  assert.ok(!mounts.some((m) => m.startsWith('/etc/')), String(mounts))
})

// 1초마다 읽어도 되는지 보는 값. 실패시키지 않는다
test('빠른 읽기 한 번에 걸린 시간과 서버의 CPU 시간', { skip: off }, async (t) => {
  const { target, signal } = await ready(t)
  const command = fastCommand(false)
  const timed = { ...command, text: `${command.text.slice(0, -1)}; times'` }
  const began = performance.now()
  let last = ''
  for (let i = 0; i < 10; i++) {
    const result = await runCommand(target, timed, { signal })
    assert.ok(result.ok)
    last = result.stdout.split('@@infradesk:end\n')[1]!
  }
  t.diagnostic(`한 번 평균 ${((performance.now() - began) / 10).toFixed(1)}ms, 마지막 times: ${last.trim().replaceAll('\n', ' / ')}`)
})

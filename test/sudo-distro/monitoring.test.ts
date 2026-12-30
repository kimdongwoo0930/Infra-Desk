// 서버의 값 읽기를 배포판마다(alpine은 busybox의 grep, stat, 셸). root로 직접 읽은 값과 견준다. 리눅스만.
// 맥은 test/monitoring/sshd.test.ts가 본다. 멈춘 네트워크 드라이브는 컨테이너에서 못 만들어 test/monitoring/commands.test.ts가 가짜로 본다
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import ssh2 from 'ssh2'
import { fastCommand, slowCommand } from '../../src/main/commands/monitoring'
import { processListScript } from '../../src/main/commands/monitoring/linux/processes'
import { runCommand, runScript } from '../../src/main/commands/run'
import { parseLinux } from '../../src/main/monitoring/parseLinux'
import { createReader } from '../../src/main/monitoring/reader'
import { createPortsWatch } from '../../src/main/monitoring/ports/watch'
import { createProgramsWatch } from '../../src/main/monitoring/programs/watch'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { Server } from '../../src/shared/models/server'
import { until } from '../helpers/pool'
import type { DiskUsage } from '../../src/shared/models/overview'
import { CONTAINER, linux, root, SERVER_KEY, SERVER_PORT, skip, SUDO_PASSWORD } from './at'

async function ready(t: TestContext, user = 'idplain') {
  const socket = connect(Number(SERVER_PORT), '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: user, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(10_000) })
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

// 열린 포트: 듣는 것은 root가 7001, 그 계정이 7002. 7002에 맺은 연결이 많아도 듣는 것은 다 나온다(목록은 맺은 연결이 나오면 그만 읽는다)
const listen = (port: number, more = ''): string =>
  `perl -MSocket -e 'socket(S,PF_INET,SOCK_STREAM,0) or die; setsockopt(S,SOL_SOCKET,SO_REUSEADDR,1); bind(S,sockaddr_in(${port},INADDR_LOOPBACK)) or die; listen(S,400) or die; ${more} sleep 120'`
const connections = 'for (1..200) { socket(my $c,PF_INET,SOCK_STREAM,0); connect($c,sockaddr_in(7002,INADDR_LOOPBACK)); push @k,$c }'

// 띄운 것은 pid로 끝낸다(pkill·killall이 없는 배포판이 있고, 남의 perl은 두어야 한다). 끝났고 port가 빈 것을 보고 다음으로 간다.
// script의 마지막은 exec여야 pid가 그대로다
let started = 0
function start(t: TestContext, user: string, script: string, port?: number): void {
  const file = `/tmp/idr-pid.${++started}`
  execFileSync('docker', ['exec', '-d', '-u', user, CONTAINER!, 'sh', '-c', `echo $$ > ${file}; ${script}`])
  const listening = port === undefined ? 'false' : `awk '$2 ~ /:${port.toString(16).toUpperCase().padStart(4, '0')}$/ && $4 == "0A" { f = 1 } END { exit !f }' /proc/net/tcp`
  t.after(() =>
    void root(`p=$(cat ${file}) || exit 1; kill $p 2>/dev/null; i=0
while { [ -d /proc/$p ] && ! grep -q '^State:.*Z' /proc/$p/status; } || ${listening}; do
  i=$((i+1)); [ $i -gt 50 ] && { echo "$p가 끝나지 않았어요" >&2; exit 1; }; sleep 0.1
done; rm -f ${file}`)
  )
}

async function ports(t: TestContext, user: string) {
  start(t, 'root', `exec ${listen(7001)}`, 7001)
  start(t, user, `exec ${listen(7002, connections)}`, 7002)
  await sleep(1500)
  const { target } = await ready(t, user)
  const admin = createAdmin({ sudo: 'sudo', log: { record: () => {} } })
  t.after(() => admin.forgetAll())
  let skew = 0
  const timers: { due: number; work: () => void; live: boolean }[] = []
  const mono = (): number => performance.now() + skew
  let changes = 0
  const watch = createPortsWatch({
    servers: () => ['a'],
    server: () => ({ id: 'a', name: 'distro', host: '127.0.0.1', port: Number(SERVER_PORT), user }) as Server,
    connection: () => target.connection,
    info: () => ({ os: 'Linux', arch: 'x86_64', hostname: 'h' }),
    admin,
    log: target.log,
    changed: () => void changes++,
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
  async function pass(ms = 0): Promise<void> {
    skew += ms
    const before = changes
    for (const timer of timers.filter((x) => x.live && x.due <= mono())) {
      timer.live = false
      timer.work()
    }
    await until(() => changes > before && timers.some((x) => x.live), '열린 포트', 40_000)
  }
  watch.want('a', () => true)
  const name = (port: number): string | null | undefined => watch.view('a')!.ports!.find((p) => p.port === port)?.process
  /** 서버의 sudo 기록에서 이 계정의 줄. sudo-rs는 기록 파일이 없어 늘 0 */
  const logged = (): number => number(`grep -c "${user} :" /var/log/sudo.log || true`)
  return { watch, pass, name, logged }
}

test('열린 포트: root 로그인은 sudo 없이 모두', { skip: off, timeout: 120_000 }, async (t) => {
  const p = await ports(t, 'root')
  await p.pass()
  assert.deepEqual([p.name(7001), p.name(7002), p.watch.view('a')!.portNames], ['perl', 'perl', undefined])
})

test('열린 포트: NOPASSWD는 저절로 모두 알고, 다시 읽어도 sudo 기록이 늘지 않는다', { skip: off, timeout: 120_000 }, async (t) => {
  const p = await ports(t, 'idnopass')
  await p.pass()
  assert.deepEqual([p.name(7001), p.name(7002)], ['perl', 'perl'])
  const lines = p.logged()
  for (let i = 0; i < 3; i++) await p.pass(60_000)
  assert.equal(p.logged(), lines)
})

test('열린 포트: 비밀번호 sudo는 내 것만 알고, 비밀번호를 주면 root의 것도', { skip: off, timeout: 120_000 }, async (t) => {
  const p = await ports(t, 'idadmin')
  await p.pass()
  assert.deepEqual([p.name(7001), p.name(7002), p.watch.view('a')!.portNames], [null, 'perl', 'ask'])
  const lines = p.logged()
  for (let i = 0; i < 3; i++) await p.pass(60_000)
  assert.equal(p.logged(), lines)
  assert.deepEqual(await p.watch.unlock('a', Buffer.from(SUDO_PASSWORD)), { ok: true, value: true })
  assert.deepEqual([p.name(7001), p.watch.view('a')!.portNames], ['perl', undefined])
})

test('열린 포트: sudo를 쓸 수 없는 계정은 내 것만. 파일 이름에 넣은 가짜 줄에 속지 않는다', { skip: off, timeout: 120_000 }, async (t) => {
  // 7001의 inode를 적은 가짜 줄이 이름에 든 파일을 열어 둔다
  start(t, 'root', `exec ${listen(7001)}`, 7001)
  await sleep(1000)
  const inode = number(`awk '$2 ~ /:1B59$/ && $4 == "0A" { print $10 }' /proc/net/tcp`)
  start(t, 'idplain', `f=$(printf '/tmp/idr-forged\\nl x -> socket:[%s]' ${inode}); : > "$f"; exec 9<"$f"; g=$(printf '/tmp/idr-forged x -> socket:[%s]' ${inode}); : > "$g"; exec 8<"$g"; exec sleep 100`)
  const p = await ports(t, 'idplain')
  t.after(() => void root('rm -f /tmp/idr-forged*'))
  await p.pass()
  assert.deepEqual([p.name(7001), p.name(7002)], [null, 'perl'])
  // 계정 이름은 소켓의 주인이다
  const owner = (port: number): string | undefined => p.watch.view('a')!.ports!.find((found) => found.port === port)?.user
  assert.deepEqual([owner(7001), owner(7002)], ['root', 'idplain'])
  const got = await p.watch.unlock('a', Buffer.from(SUDO_PASSWORD))
  assert.ok(!got.ok && got.message.startsWith('비밀번호가 틀렸거나'), JSON.stringify(got))
})

// 많이 쓰는 프로그램: 다른 계정의 것도 sudo 없이 /proc에서 읽는다(alpine은 busybox의 awk와 cat)
test('프로그램: CPU를 쓰는 다른 계정의 것이 맨 위에', { skip: off, timeout: 60_000 }, async (t) => {
  start(t, 'idadmin', `exec perl -e '1 while 1'`)
  const { target } = await ready(t)
  const watch = createProgramsWatch({
    server: () => ({ id: 'a', name: 'distro', host: '127.0.0.1', port: Number(SERVER_PORT), user: 'idplain' }) as Server,
    connection: () => target.connection,
    info: () => ({ os: 'Linux', arch: 'x86_64', hostname: 'h' }),
    log: target.log,
    changed: () => {},
    everySec: () => 5
  })
  t.after(() => watch.stop())
  watch.want('a', () => true)
  const rows = () => watch.view('a')?.programs?.rows ?? []
  // 두 번 읽어야 CPU가 나온다
  await until(() => rows().some((row) => row.cpu !== undefined), '프로그램', 20_000)
  const top = [...rows()].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0))[0]!
  const cores = number('grep -c "^cpu[0-9]" /proc/stat')
  assert.deepEqual([top.name, top.user], ['perl', 'idadmin'], JSON.stringify(rows()))
  assert.ok(top.cpu! > 50 / cores && top.memory > 0, JSON.stringify(top))
})

// 모니터링 탭을 보는 동안 5초마다 읽어도 되는지 보는 값. 실패시키지 않는다
test('프로그램 목록 한 번에 걸린 시간과 서버의 CPU 시간', { skip: off }, async (t) => {
  const { target, signal } = await ready(t)
  const command = processListScript()
  const timed = { ...command, script: `${command.script}\ntimes` }
  const began = performance.now()
  let last = ''
  for (let i = 0; i < 10; i++) {
    const result = await runScript({ ...target, server: { id: 'a', name: 'distro' } }, timed, { signal })
    assert.ok(result.ok)
    last = result.stdout.split('@@infradesk:end\n')[1]!
  }
  t.diagnostic(`프로세스 ${number('ls -d /proc/[0-9]* | wc -l')}개, 한 번 평균 ${((performance.now() - began) / 10).toFixed(1)}ms, 마지막 times: ${last.trim().replaceAll('\n', ' / ')}`)
})

// 이름을 꾸며 표에서 숨지 못한다. perl의 $0은 comm(프로세스 이름)도 바꾼다
test('프로그램: 빈칸뿐인 이름, 줄바꿈이 든 이름, stat처럼 생긴 이름도 제 계정과 CPU로', { skip: off, timeout: 60_000 }, async (t) => {
  for (const name of ['   ', 'a\\nb', 'x) S 1 2 3']) start(t, 'idadmin', `exec perl -e '$0 = "${name}"; 1 while 1'`)
  await sleep(1000)
  const { target } = await ready(t)
  const watch = createProgramsWatch({
    server: () => ({ id: 'a', name: 'distro', host: '127.0.0.1', port: Number(SERVER_PORT), user: 'idplain' }) as Server,
    connection: () => target.connection,
    info: () => ({ os: 'Linux', arch: 'x86_64', hostname: 'h' }),
    log: target.log,
    changed: () => {},
    everySec: () => 5
  })
  t.after(() => watch.stop())
  watch.want('a', () => true)
  const rows = () => watch.view('a')?.programs?.rows ?? []
  await until(() => rows().some((row) => row.cpu !== undefined), '프로그램', 20_000)
  // idadmin에게는 띄운 셋뿐이다. 줄이 어긋나면 수나 이름이 달라진다
  const mine = rows().filter((row) => row.user === 'idadmin')
  const names = mine.map((row) => row.name.replace(/pid \d+/, 'pid N')).sort()
  assert.deepEqual(names, ['a b', 'x) S 1 2 3', '이름 없음 (pid N)'], JSON.stringify(rows()))
  assert.ok(mine.every((row) => row.count === 1 && row.cpu! > 0), JSON.stringify(mine))
})

// 컨테이너는 프로세스가 몇 개뿐이라 수백 개일 때의 시간을 따로 잰다. 실패시키지 않는다
test('프로그램 목록: 프로세스가 300개 더 있을 때 걸린 시간', { skip: off, timeout: 60_000 }, async (t) => {
  t.after(() => void root('for p in $(cat /tmp/idr-sleeps); do kill $p 2>/dev/null; done; rm -f /tmp/idr-sleeps'))
  execFileSync('docker', ['exec', '-d', '-u', 'idplain', CONTAINER!, 'sh', '-c', 'i=0; while [ $i -lt 300 ]; do sleep 60 & echo $! >> /tmp/idr-sleeps; i=$((i+1)); done; wait'])
  await sleep(2000)
  const { target, signal } = await ready(t)
  const command = processListScript()
  const timed = { ...command, script: `${command.script}\ntimes` }
  const began = performance.now()
  let last = ''
  for (let i = 0; i < 5; i++) {
    const result = await runScript({ ...target, server: { id: 'a', name: 'distro' } }, timed, { signal })
    assert.ok(result.ok)
    last = result.stdout.split('@@infradesk:end\n')[1]!
  }
  t.diagnostic(`프로세스 ${number('ls -d /proc/[0-9]* | wc -l')}개, 한 번 평균 ${((performance.now() - began) / 5).toFixed(1)}ms, 마지막 times: ${last.trim().replaceAll('\n', ' / ')}`)
})

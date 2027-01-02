// 컨테이너 읽기를 배포판마다 진짜 docker 클라이언트로. 데몬은 러너의 것이다(이 suite의 서버 컨테이너에만 소켓을 붙인다).
// 견본 컨테이너는 러너에서 띄우고 끝나면 지운다. 리눅스의 GitHub에서만: 다른 곳에서는 docker를 부르지 않는다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { connect } from 'node:net'
import { join } from 'node:path'
import { after, before, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { composeFindScript, readFound } from '../../src/main/commands/containers/common/composeFind'
import { containerListScript, containerStatsScript } from '../../src/main/commands/containers/common/list'
import { dockerPlaces } from '../../src/main/commands/containers/places'
import { runScript, type Script } from '../../src/main/commands/run'
import { createPulls } from '../../src/main/containers/pulls'
import { createContainerReader } from '../../src/main/containers/reader'
import { createRedeploys } from '../../src/main/containers/redeploys'
import { createContainerShells } from '../../src/main/containers/shells'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { createEnvViews } from '../../src/main/containers/envViews'
import { createLogStreams } from '../../src/main/containers/logStreams'
import type { CommandEntry } from '../../src/main/log/record'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { ComposeRun, Container, ContainerList, LogBatch, LogLine, PullRun, RunSpec } from '../../src/shared/models/containers'
import type { Server } from '../../src/shared/models/server'
import { judgeContainer } from '../../src/shared/rules/containers'
import { remembering } from '../helpers/redeploys'
import { linux, put, root, SERVER_KEY, SERVER_PORT, skip, SUDO_PASSWORD } from './at'

const off = skip || !linux
const IMAGE = 'alpine:3'
const LABEL = 'idr-containers-test'
/** 목록과 기록 어디에도 나오면 안 되는 것 */
const SECRETS = ['idr-secret-env', 'idr-secret-arg', 'idr-secret-health']

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim()
const run = (name: string, options: string[], ...command: string[]): string => docker('run', '-d', '--name', name, '--label', LABEL, ...options, IMAGE, ...command)
// helpers/temp의 것은 여기의 after보다 먼저 지워진다. 뒷정리가 끝난 뒤에 지우게 직접 만든다
let composeDir = ''
let composeFile = ''

before(async () => {
  if (off) return
  docker('pull', '-q', IMAGE)
  run('idr-run', ['-e', 'API_TOKEN=idr-secret-env', '--restart', 'unless-stopped', '-p', '127.0.0.1:18080:80', '-p', '18081:81/udp', '--expose', '82'], 'sh', '-c', 'sleep 900', 'idr-secret-arg')
  run('idr-sick', ['--health-cmd', 'echo idr-secret-health; exit 1', '--health-interval', '1s', '--health-retries', '1'], 'sleep', '900')
  run('idr-failed', [], 'sh', '-c', 'exit 3')
  run('idr-stopped', [], 'sleep', '900')
  docker('stop', '-t', '1', 'idr-stopped')
  composeDir = mkdtempSync(join(tmpdir(), 'infradesk-test-'))
  // 로그(표준 출력과 오류), 마운트, 환경변수
  run('idr-talk', ['-e', 'GREETING=hello', '-v', `${composeDir}:/data:ro`, '-v', 'idr-vol:/vol'], 'sh', '-c', 'echo idr-log-one; echo idr-log-two >&2; sleep 900')
  run('idr-mute', ['--log-driver', 'none'], 'sleep', '900')
  composeFile = join(composeDir, 'compose.yml')
  const service = `    image: ${IMAGE}\n    command: sleep 900\n    labels: ['${LABEL}']\n`
  writeFileSync(composeFile, `services:\n  redis:\n${service}  bot:\n${service}    depends_on:\n      redis:\n        condition: service_started\n`)
  docker('compose', '-p', 'idrshop', '-f', composeFile, 'up', '-d')
  // 포트를 아주 많이 연 것: 틀의 len이 진짜 docker에서 도는지
  run('idr-manyports', ['--expose', '1000-1500'], 'sleep', '900')
  // 사용량을 잴 때 열 개쯤 돌게
  for (let i = 0; i < 6; i++) run(`idr-idle-${i}`, [], 'sleep', '900')
  await sleep(5000)
})

after(() => {
  if (off) return
  // 하나가 실패해도 나머지는 치운다. compose로 띄운 것도 같은 라벨이라 파일 없이 지운다
  const failed: unknown[] = []
  const tidy = (work: () => void): void => {
    try {
      work()
    } catch (error) {
      failed.push(error)
    }
  }
  tidy(() => {
    const left = docker('ps', '-aq', '--filter', `label=${LABEL}`).split('\n').filter(Boolean)
    if (left.length > 0) docker('rm', '-f', ...left)
  })
  tidy(() => void docker('network', 'rm', 'idrshop_default'))
  // compose 재배포 시험의 것. 돌지 않았으면 없다
  for (const left of [['network', 'rm', 'idrstack_default'], ['volume', 'rm', 'idrstack_data'], ['rmi', 'idr-compose-img:latest']]) {
    try {
      docker(...left)
    } catch {
      // 없는 것
    }
  }
  tidy(() => void docker('volume', 'rm', 'idr-vol'))
  tidy(() => rmSync(composeDir, { recursive: true, force: true }))
  assert.deepEqual(failed, [])
})

async function ready(t: TestContext, user: string) {
  const socket = connect(Number(SERVER_PORT), '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: user, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(10_000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(readFileSync(SERVER_KEY!)) as ssh2.ParsedKey
  assert.ok((await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(10_000) })).ok)
  const logged: CommandEntry[] = []
  const log = { record: (entry: CommandEntry) => void logged.push(entry) }
  const admin = createAdmin({ sudo: 'sudo', log })
  t.after(() => admin.forgetAll())
  const server = { id: 'a', name: 'distro', host: '127.0.0.1', port: Number(SERVER_PORT), user } as Server
  const reader = createContainerReader({ server, connection: opened.connection, places: { ...dockerPlaces(false), keepSec: 3 }, admin, log })
  t.after(() => reader.close())
  return { reader, logged, admin, connection: opened.connection }
}

const byName = (list: ContainerList, name: string): Container => {
  assert.ok(list.state === 'ok', JSON.stringify(list))
  const found = list.containers.find((c) => c.name === name)
  assert.ok(found, `${name}이 없어요: ${list.containers.map((c) => c.name).join(' ')}`)
  return found
}

/** 러너에서 직접 본 것과 견준다 */
function same(list: ContainerList, root: boolean): void {
  assert.ok(list.state === 'ok', JSON.stringify(list))
  assert.equal(list.root, root)
  assert.equal(list.server, docker('version', '--format', '{{.Server.Version}}'))
  assert.deepEqual(list.containers.map((c) => c.id).sort(), docker('ps', '-aq', '--no-trunc').split('\n').sort())

  const running = byName(list, 'idr-run')
  assert.deepEqual([running.state, running.health, running.restartPolicy, running.image, running.hostNetwork, running.networks], ['running', undefined, 'unless-stopped', IMAGE, false, ['bridge']])
  assert.ok(running.startedAt! > Date.now() - 600_000 && running.createdAt! <= running.startedAt! && running.finishedAt === undefined, JSON.stringify(running))
  const ports = running.ports.map((p) => `${p.container}/${p.proto}${p.host ? ` ${p.host.ip}:${p.host.port}` : ''}`)
  assert.ok(ports.includes('80/tcp 127.0.0.1:18080') && ports.includes('81/udp 0.0.0.0:18081') && ports.includes('82/tcp'), String(ports))

  const many = byName(list, 'idr-manyports')
  assert.deepEqual([many.ports, many.manyPorts], [[], true])

  const sick = byName(list, 'idr-sick')
  assert.equal(sick.health, 'unhealthy')
  assert.deepEqual(judgeContainer(sick), { kind: 'problem', why: 'unhealthy' })
  const failed = byName(list, 'idr-failed')
  assert.deepEqual([failed.state, failed.exitCode], ['exited', 3])
  assert.deepEqual(judgeContainer(failed), { kind: 'problem', why: 'exit-code' })
  const stopped = byName(list, 'idr-stopped')
  assert.deepEqual(judgeContainer(stopped), { kind: 'stopped' }, JSON.stringify(stopped))
  assert.ok(stopped.finishedAt)

  const bot = byName(list, 'idrshop-bot-1').compose!
  assert.deepEqual([bot.project, bot.service, bot.configFiles, bot.oneoff], ['idrshop', 'bot', [composeFile], false])
  assert.deepEqual(bot.dependsOn, [{ service: 'redis', condition: 'service_started' }])
  assert.ok(bot.configHash && bot.version && !bot.version.startsWith('1.') && bot.workingDir, JSON.stringify(bot))
}

const quiet = (...things: unknown[]): void => {
  const all = JSON.stringify(things)
  for (const secret of SECRETS) assert.ok(!all.includes(secret), `${secret}이 새어 나왔어요`)
}

test('compose가 붙인 라벨의 모양', { skip: off }, () => {
  // 기억으로 적은 모양을 진짜 출력으로 확인한다
  console.log(docker('inspect', '--format', '{{json .Config.Labels}}', 'idrshop-bot-1'))
})

test('권한 없는 계정은 읽지 못하고 비밀번호를 보내지 않는다', { skip: off }, async (t) => {
  for (const user of ['idplain', 'idadmin']) {
    const { reader, logged } = await ready(t, user)
    const got = await reader.list()
    assert.deepEqual(got, { state: 'denied', sudo: 'password' })
    assert.ok(!logged.some((entry) => entry.label.startsWith('관리자 권한으로')), JSON.stringify(logged.map((e) => e.label)))
  }
})

test('묻지 않는 sudo: root로 읽는다', { skip: off }, async (t) => {
  const { reader, logged } = await ready(t, 'idnopass')
  const got = await reader.list()
  same(got, true)
  const used = await reader.usage()
  assert.ok(used.state === 'ok', JSON.stringify(used))
  quiet(got, used, logged)
})

/** 통로의 글이 남긴 프로세스: 낱말을 기다리는 것(timeout과 읽는 셸)과 root의 셸 */
const piped = (): string[] =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const line = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')
        return /IFS= read -r l|idr_s=/.test(line) ? [`${pid} ${line.slice(0, 80)}`] : []
      } catch {
        return []
      }
    })

// dash, bash, busybox(alpine의 sh와 timeout)에서 같은 글이 돈다
test('통로: 목록 세 번과 사용량 한 번에 sudo 한 번, 닫으면 남는 것이 없다', { skip: off }, async (t) => {
  const { reader, logged, admin } = await ready(t, 'idnopass')
  for (let i = 0; i < 3; i++) same(await reader.list(), true)
  const used = await reader.usage()
  assert.ok(used.state === 'ok' && used.usage.length > 0, JSON.stringify(used))
  assert.equal(logged.filter((entry) => entry.label === '관리자 권한으로 컨테이너 읽는 통로 열기').length, 1, JSON.stringify(logged.map((e) => e.label)))
  assert.ok(piped().length >= 2, '기다리는 통로가 보이지 않아요')
  admin.forgetAll()
  for (let i = 0; i < 50 && piped().length > 0; i++) await sleep(100)
  assert.deepEqual(piped(), [])
})

test('docker 그룹의 계정: 그대로 읽고 사용량도', { skip: off }, async (t) => {
  const { reader, logged } = await ready(t, 'iddocker')
  const got = await reader.list()
  same(got, false)
  const used = await reader.usage()
  assert.ok(used.state === 'ok', JSON.stringify(used))
  const id = byName(got, 'idr-run').id
  const mine = used.usage.find((u) => u.id === id)
  assert.ok(mine && mine.cpuPercent! >= 0 && mine.cpuPercent! < 50 && mine.memoryBytes! > 0 && mine.memoryBytes! < mine.memoryLimitBytes!, JSON.stringify(mine))
  assert.ok(!used.usage.some((u) => u.id === byName(got, 'idr-failed').id && u.memoryBytes), '끝난 컨테이너의 메모리')
  quiet(got, used, logged)
})

// 5초마다 불러도 되는지 보는 값. 실패시키지 않는다
const ticks = (pid: string): number => {
  const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')
  return Number(fields[11]) + Number(fields[12])
}
const pidsOf = (name: string): string[] => execFileSync('sh', ['-c', `pidof ${name} || true`], { encoding: 'utf8' }).trim().split(' ').filter(Boolean)
const total = (name: string): number => pidsOf(name).reduce((sum, pid) => sum + ticks(pid), 0)
/** sh의 times 두 줄("0m0.01s 0m0.02s")의 합(ms). 둘째 줄이 자식(docker) */
const cpuMs = (times: string): number => [...times.matchAll(/(\d+)m([\d.]+)s/g)].reduce((sum, [, m, s]) => sum + (Number(m) * 60 + Number(s)) * 1000, 0)

test('목록과 사용량 한 번에 걸리는 시간과 서버의 CPU', { skip: off }, async (t) => {
  const { connection } = await ready(t, 'iddocker')
  const target = { connection, server: { name: 'distro' }, log: { record: () => {} } }
  const host = 'unix:///var/run/docker.sock'
  const places = dockerPlaces(false)
  const count = docker('ps', '-q').split('\n').length
  const rounds = 10
  const idle = { dockerd: total('dockerd'), containerd: total('containerd') }
  await sleep(5000)
  const background = { dockerd: (total('dockerd') - idle.dockerd) * 2, containerd: (total('containerd') - idle.containerd) * 2 }

  const measure = async (what: string, script: Script): Promise<void> => {
    const before = { dockerd: total('dockerd'), containerd: total('containerd') }
    let client = 0
    const began = performance.now()
    for (let i = 0; i < rounds; i++) {
      const result = await runScript(target, { ...script, script: `${script.script}times\n` }, { signal: AbortSignal.timeout(30_000), maxBytes: 4 * 1024 * 1024 })
      assert.ok(result.ok)
      client += cpuMs(result.stdout.split('@@infradesk:end\n')[1]!)
    }
    const wall = (performance.now() - began) / rounds
    // 틱 하나는 10ms
    const daemon = ((total('dockerd') - before.dockerd) * 10) / rounds
    const shim = ((total('containerd') - before.containerd) * 10) / rounds
    t.diagnostic(`${what} (돌고 있는 ${count}개): 한 번 ${wall.toFixed(0)}ms, CPU 시간 docker 명령 ${(client / rounds).toFixed(0)}ms + dockerd ${daemon.toFixed(0)}ms + containerd ${shim.toFixed(0)}ms`)
  }
  await measure('목록', containerListScript('/usr/bin/docker', host, places))
  await measure('사용량', containerStatsScript('/usr/bin/docker', host, places))
  t.diagnostic(`아무것도 안 할 때 10초에 dockerd ${background.dockerd * 10}ms, containerd ${background.containerd * 10}ms`)

  // cgroup 파일을 바로 읽는 길. 러너에서 잰다(서버 컨테이너에서는 자기 cgroup만 보인다). 값만 본다
  const ids = docker('ps', '-q', '--no-trunc').split('\n')
  const read = `for id in ${ids.join(' ')}; do
d=/sys/fs/cgroup/system.slice/docker-$id.scope; [ -d $d ] || d=/sys/fs/cgroup/docker/$id
while read -r k v; do [ "$k" = usage_usec ] && cpu=$v; done < $d/cpu.stat
read -r mem < $d/memory.current
while read -r k v; do [ "$k" = inactive_file ] && idle=$v; done < $d/memory.stat
echo "$id $cpu $((mem - idle))"
done
times`
  const began = performance.now()
  let last = ''
  for (let i = 0; i < rounds; i++) last = execFileSync('sh', ['-c', read], { encoding: 'utf8' })
  const lines = last.trim().split('\n')
  assert.equal(lines.filter((line) => /^[0-9a-f]{64} \d+ \d+$/.test(line)).length, ids.length, last)
  t.diagnostic(`cgroup 파일 (돌고 있는 ${ids.length}개, 러너에서 바로): 한 번 ${((performance.now() - began) / rounds).toFixed(1)}ms, 셸의 CPU 시간 ${cpuMs(lines.slice(-2).join(' ')).toFixed(0)}ms`)
})

/** 서버에 남은 docker logs. 러너의 /proc에서 컨테이너 안의 것도 보인다 */
const following = (): string[] =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const words = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
        return words.includes('logs') && words.includes('--timestamps') ? [pid] : []
      } catch {
        return []
      }
    })

for (const user of ['iddocker', 'idnopass']) {
  test(`${user}: 로그가 흐르고 닫으면 남지 않는다. 이어 받기, 로그를 남기지 않는 컨테이너, 마운트, 환경변수`, { skip: off }, async (t) => {
    const { reader, logged } = await ready(t, user)
    const list = await reader.list()
    const talk = byName(list, 'idr-talk')
    assert.deepEqual(
      talk.mounts.map((m) => [m.type, m.target, m.rw, m.inexact]),
      [
        ['bind', '/data', false, undefined],
        ['volume', '/vol', true, undefined]
      ]
    )
    assert.equal(talk.mounts[0]!.source, composeDir)
    assert.equal(talk.mounts[1]!.name, 'idr-vol')

    const batches: LogBatch[] = []
    const streams = createLogStreams({
      open: (_server, id, request, sink, wanted) => reader.logs({ ...request, id }, sink, wanted),
      lines: () => 500,
      send: (owner, batch) => (batches.push(batch), void setImmediate(() => streams.ack(owner, batch.key))),
      failed: () => {}
    })
    t.after(() => streams.stopAll())
    const lines = (key: number): LogLine[] => batches.filter((b) => b.key === key).flatMap((b) => b.lines)
    const until = async (ready: () => boolean): Promise<void> => {
      for (let i = 0; i < 200 && !ready(); i++) await sleep(100)
      assert.ok(ready(), JSON.stringify(batches))
    }

    assert.deepEqual(await streams.open(1, 'a', talk.id, { key: 1, follow: true }, () => true), { state: 'ok' })
    await until(() => lines(1).length >= 2)
    assert.deepEqual(lines(1).map((l) => l.text).sort(), ['idr-log-one', 'idr-log-two'])
    assert.ok(lines(1).every((l) => l.at))
    assert.ok(following().length > 0, '따라가는 docker가 보이지 않아요')
    streams.stop(1)
    for (let i = 0; i < 50 && following().length > 0; i++) await sleep(100)
    assert.deepEqual(following(), [])

    // --since는 같은 때의 줄도 준다
    const last = lines(1).map((l) => l.at!).sort().at(-1)!
    await streams.open(1, 'a', talk.id, { key: 2, follow: false, since: last }, () => true)
    await until(() => batches.some((b) => b.key === 2 && b.ended))
    assert.ok(lines(2).some((l) => l.at === last), JSON.stringify(lines(2)))

    // logging driver가 none이면 시각 없는 줄 하나와 실패한 끝
    await streams.open(1, 'a', byName(list, 'idr-mute').id, { key: 3, follow: true }, () => true)
    await until(() => batches.some((b) => b.key === 3 && b.ended))
    console.log(JSON.stringify(lines(3)))
    assert.ok(lines(3).length > 0 && lines(3).every((l) => l.at === undefined))
    assert.notEqual(batches.find((b) => b.key === 3 && b.ended)!.exit, 0)

    const views = createEnvViews({
      read: async (_server, id) => {
        const got = await reader.env(id)
        return got.state === 'ok' ? { ...got, compose: false } : got
      },
      mask: () => true,
      proof: () => ({ state: 'gone' }),
      note: () => {}
    })
    const env = await views.open(1, 'a', talk.id)
    assert.ok(env.state === 'ok', JSON.stringify(env))
    const by = Object.fromEntries(env.rows.map((row) => [row.name, row]))
    assert.equal(by['GREETING']!.source, 'run')
    assert.equal(by['PATH']!.source, 'image')
    assert.equal(views.reveal(1, 'a', talk.id, by['GREETING']!.at), 'hello')
    const secret = await views.open(1, 'a', byName(list, 'idr-run').id)
    assert.ok(secret.state === 'ok' && secret.rows.some((row) => row.name === 'API_TOKEN' && !row.revealable && row.value === undefined))
    quiet(secret, env, logged)
    assert.ok(!JSON.stringify(logged).includes('idr-log-one'))
  })
}

/** 컨테이너 안에서 처음의 것 말고 도는 프로세스. 러너에서 본다 */
const inside = (name: string): string[] => docker('top', name, '-eo', 'pid,args').split('\n').slice(1).filter((line) => !/sleep 900|sleep 901/.test(line))
/** 서버에 남은 docker 클라이언트 */
const clients = (): string[] =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const line = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')
        return / exec (-it )?/.test(line) && line.includes('docker.sock') ? [`${pid} ${line.slice(0, 120)}`] : []
      } catch {
        return []
      }
    })

const untilTrue = async (check: () => boolean, ms = 10_000): Promise<boolean> => {
  for (let i = 0; i < ms / 100 && !check(); i++) await sleep(100)
  return check()
}

test('시작·정지·재시작: docker 그룹의 계정과 비밀번호를 묻는 sudo', { skip: off }, async (t) => {
  run('idr-change', [], 'sh', '-c', 'trap "exit 0" TERM; sleep 900 & wait')
  const state = (): string => docker('inspect', '--format', '{{.State.Status}}', 'idr-change')
  for (const user of ['iddocker', 'idadmin']) {
    const { reader, admin } = await ready(t, user)
    if (user === 'idadmin') assert.equal((await reader.unlock(Buffer.from(SUDO_PASSWORD), () => true)).state, 'ok')
    const id = byName(await reader.list(), 'idr-change').id
    const change = (kind: 'start' | 'stop' | 'restart') => reader.change({ change: kind, id, name: 'idr-change' })
    assert.deepEqual(await change('stop'), { state: 'done' })
    assert.equal(state(), 'exited')
    assert.deepEqual(await change('start'), { state: 'done' })
    assert.equal(state(), 'running')
    assert.deepEqual(await change('restart'), { state: 'done' })
    assert.equal(state(), 'running')
    admin.forgetAll()
  }
})

test('컨테이너 셸: bash, sh만, 셸 없는 것. 닫으면 컨테이너 안과 서버에 남는 것이 없다', { skip: off }, async (t) => {
  docker('pull', '-q', 'bash:5')
  docker('run', '-d', '--name', 'idr-bash', '--label', LABEL, 'bash:5', 'sleep', '901')
  run('idr-noshell', [], 'sh', '-c', 'rm /bin/sh; exec sleep 900')
  await sleep(1000)
  for (const user of ['iddocker', 'idnopass', 'idadmin']) {
    const { reader, admin, connection, logged } = await ready(t, user)
    if (user === 'idadmin') assert.equal((await reader.unlock(Buffer.from(SUDO_PASSWORD), () => true)).state, 'ok')
    const list = await reader.list()
    const watch = { view: () => (list.state === 'ok' ? list : {}), shell: () => reader.shell() } as unknown as ContainersWatch
    const shells = createContainerShells({ watch: () => watch, admin })
    const server = { id: 'a', name: 'distro', host: '127.0.0.1', port: Number(SERVER_PORT), user } as Server
    // 남는 것은 가끔이라 계정마다 bash는 다섯 번 닫는다
    for (const name of ['idr-bash', 'idr-bash', 'idr-bash', 'idr-bash', 'idr-bash', 'idr-run', 'idr-noshell']) {
      const got = await shells.open(server, connection, byName(list, name).id, { cols: 80, rows: 24 }, () => true)
      assert.ok('channel' in got, `${user} ${name}: ${'problem' in got ? got.problem : 'refused'}`)
      let text = ''
      let closed = false
      got.channel.on('data', (data: Buffer) => (text += data.toString()))
      got.channel.on('close', () => (closed = true))
      got.channel.resume()
      if (name === 'idr-noshell') {
        assert.ok(await untilTrue(() => closed), `${user} ${name}: 끝나지 않아요 ${JSON.stringify(text)}`)
        console.log(user, name, JSON.stringify(text))
        assert.match(text, /executable file|no such file|not found/i)
        continue
      }
      got.channel.write('echo idr-$((40+2)) ${BASH_VERSION:+bash}; sleep 500 &\n')
      assert.ok(await untilTrue(() => /idr-42/.test(text)), `${user} ${name}: ${JSON.stringify(text)}`)
      assert.equal(/idr-42 bash/.test(text), name === 'idr-bash', JSON.stringify(text))
      // Ctrl+P(앞 명령)가 docker의 떼기 글쇠로 먹히지 않고 한 번에 간다
      if (name === 'idr-bash') {
        got.channel.write('echo idr-$((1+1))-p\n')
        assert.ok(await untilTrue(() => /idr-2-p/.test(text)), JSON.stringify(text))
        const before = text.split('idr-2-p').length
        got.channel.write('\x10\n')
        assert.ok(await untilTrue(() => text.split('idr-2-p').length > before), `Ctrl+P: ${JSON.stringify(text.slice(-400))}`)
      }
      // 비밀번호와 sudo의 물음은 화면에 없다
      assert.ok(!text.includes(SUDO_PASSWORD) && !text.includes('infradesk'), JSON.stringify(text))
      assert.ok(inside(name).length >= 1, inside(name).join('\n'))
      // 탭을 닫은 것
      got.channel.close()
      const gone = await untilTrue(() => inside(name).length === 0 && clients().length === 0)
      console.log(user, name, '닫은 뒤 컨테이너 안:', JSON.stringify(inside(name)), '서버:', JSON.stringify(clients()))
      // 남았으면 까닭을 알 수 있게
      if (!gone) console.log(execFileSync('ps', ['-eo', 'pid,ppid,pgid,sid,stat,tty,args']).toString().split('\n').filter((line) => /sh -c|sudo|docker/.test(line)).map((line) => line.slice(0, 160)).join('\n'))
      assert.ok(gone, `${user} ${name}: 남았어요 ${inside(name).join(' | ')} ${clients().join(' | ')}`)
    }
    // exit하면 채널이 끝난다(서버의 셸로 떨어지지 않는다)
    const got = await shells.open(server, connection, byName(list, 'idr-run').id, { cols: 80, rows: 24 }, () => true)
    assert.ok('channel' in got)
    let closed = false
    got.channel.on('data', () => {})
    got.channel.on('close', () => (closed = true))
    got.channel.resume()
    got.channel.write('exit\n')
    assert.ok(await untilTrue(() => closed))
    // 지켜보던 것도 남지 않는다
    assert.ok(await untilTrue(() => clients().length === 0), clients().join(' | '))
    assert.ok(!JSON.stringify(logged).includes(SUDO_PASSWORD))
    admin.forgetAll()
  }
})

// compose 재배포. 스택의 파일은 서버 컨테이너 안에 두고 거기서 띄운다: 라벨의 경로를 앱이 그대로 읽는다
const STACK = '/srv/idr-stack'
const composeV2 = (): boolean => /^v?[2-9]\./.test(root('docker compose version --short 2>/dev/null || true').trim())
const onServer = (words: string): string => root(`cd ${STACK} && docker compose -p idrstack ${words} 2>&1`)

interface StackOptions {
  extra?: boolean
  volumeLabel?: string
  stubborn?: boolean
  /** 띄운 셸의 변수로만 주는 값 */
  shellVar?: boolean
}

function writeStack({ extra, volumeLabel, stubborn, shellVar }: StackOptions = {}): void {
  const common = `    labels: ['${LABEL}']\n`
  const web = stubborn ? `    command: ['sh', '-c', 'trap "" TERM; sleep 900']\n    stop_grace_period: 5s\n` : '    command: sleep 900\n'
  put(
    `${STACK}/compose.yml`,
    `services:\n  web:\n    image: idr-compose-img:latest\n${web}${common}    environment:\n      GREETING: \${GREETING:-none}\n${shellVar ? '      FROM_SHELL: ${IDR_FROM_SHELL}\n' : ''}    volumes: ['data:/data']\n` +
      `  db:\n    image: ${IMAGE}\n    command: sleep 900\n${common}` +
      (extra ? `  extra:\n    image: ${IMAGE}\n    command: sleep 900\n${common}` : '') +
      `volumes:\n  data:${volumeLabel ? `\n    labels: ['${volumeLabel}']` : ' {}'}\n`
  )
}

const greet = (word: string): void => put(`${STACK}/.env`, `GREETING=${word}\n`)
const inspected = (name: string, format: string): string => docker('inspect', '--format', format, name)

function freshStack(options?: StackOptions): void {
  root(`mkdir -p ${STACK} && chmod 755 ${STACK}`)
  docker('tag', IMAGE, 'idr-compose-img:latest')
  writeStack(options)
  greet('one')
  onServer('down -v --remove-orphans')
  onServer('up -d')
}

async function redeploying(t: TestContext, user: string) {
  const made = await ready(t, user)
  if (user === 'idadmin') assert.equal((await made.reader.unlock(Buffer.from(SUDO_PASSWORD), () => true)).state, 'ok')
  /** 끊긴 뒤에 다시 붙은 reader로 바꿔 끼운다 */
  const live = { reader: made.reader }
  const watch = { compose: () => live.reader, serverKey: () => 'one', busyIn: () => false, mark: () => {}, view: () => ({ containers: [] }), reread: async () => true } as unknown as ContainersWatch
  const redeploys = remembering(createRedeploys({ watch: () => watch, changed: () => {} }))
  const actions = async (): Promise<Record<string, string>> => {
    const got = await redeploys.check('a', 'idrstack')
    assert.ok(got.state === 'ok' && !got.plan.blind, `${user}: ${JSON.stringify(got)}`)
    return Object.fromEntries(got.plan.services.map((s) => [s.name, s.action]))
  }
  const ended = async (): Promise<ComposeRun> => {
    await untilTrue(() => redeploys.run('a', 'idrstack')?.status !== 'running', 120_000)
    const run = redeploys.run('a', 'idrstack')!
    console.log(user, JSON.stringify(run))
    return run
  }
  const apply = async (): Promise<ComposeRun> => {
    assert.deepEqual(await redeploys.start('a', 'idrstack'), { state: 'started' })
    return ended()
  }
  const cut = async (): Promise<void> => assert.ok(await untilTrue(() => redeploys.run('a', 'idrstack')?.lost !== undefined, 30_000), JSON.stringify(redeploys.run('a', 'idrstack')))
  return { ...made, live, redeploys, actions, apply, ended, cut }
}

const temps = (): string => root('ls -d /tmp/infradesk-compose.* 2>/dev/null || true').trim()

test('compose v2가 없는 서버는 확인에서 멈춘다', { skip: off }, async (t) => {
  if (composeV2()) return t.skip('compose v2가 있어요')
  const { redeploys } = await redeploying(t, 'iddocker')
  assert.deepEqual(await redeploys.check('a', 'idrshop'), { state: 'refused', why: 'nocompose' })
})

for (const user of ['iddocker', 'idnopass', 'idadmin']) {
  test(`${user}: compose 재배포. 안 바꾼 스택은 모두 그대로, 바꾼 것만 다시 만든다`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    freshStack()
    console.log('compose', root('docker compose version --short').trim())
    const { actions, apply, logged } = await redeploying(t, user)
    // config --hash가 라벨의 config-hash와 같다
    assert.deepEqual(await actions(), { db: 'same', web: 'same' })
    const dry = onServer('up -d --dry-run 2>&1 || true')
    console.log(dry)
    assert.doesNotMatch(dry, /Recreate/)

    greet('two')
    writeStack({ extra: true })
    onServer('stop -t 1 db')
    assert.deepEqual(await actions(), { web: 'config', extra: 'create', db: 'start' })
    const done = await apply()
    assert.equal(done.status, 'done')
    assert.match(inspected('idrstack-web-1', '{{json .Config.Env}}'), /GREETING=two/)
    assert.equal(inspected('idrstack-db-1', '{{.State.Status}}'), 'running')
    assert.deepEqual(await actions(), { db: 'same', extra: 'same', web: 'same' })

    // 파일에서 지운 서비스는 그대로 둔다
    writeStack()
    assert.deepEqual(await actions(), { extra: 'orphan', db: 'same', web: 'same' })
    assert.equal((await apply()).status, 'done')
    assert.equal(inspected('idrstack-extra-1', '{{.State.Status}}'), 'running')

    // 같은 이름의 이미지가 바뀌면 해시는 같고 이미지가 다르다
    docker('pull', '-q', 'bash:5')
    docker('tag', 'bash:5', 'idr-compose-img:latest')
    assert.equal((await actions())['web'], 'image')
    assert.equal((await apply()).status, 'done')
    assert.equal(inspected('idrstack-web-1', '{{.Image}}'), docker('image', 'inspect', '--format', '{{.Id}}', 'bash:5'))

    // 볼륨의 설정이 바뀌어도 "다시 만들까요?"에 저절로 '예'라고 하지 않는다
    docker('exec', 'idrstack-web-1', 'sh', '-c', 'echo keep > /data/keep')
    writeStack({ volumeLabel: 'idr=changed' })
    await actions()
    await apply()
    onServer('up -d </dev/null || true')
    assert.equal(docker('exec', 'idrstack-web-1', 'cat', '/data/keep'), 'keep')

    assert.equal(temps(), '')
    assert.ok(!JSON.stringify(logged).includes(SUDO_PASSWORD))
  })
}

test('확인한 뒤에 파일이 바뀌면 돌리지 않는다', { skip: off }, async (t) => {
  if (!composeV2()) return t.skip('compose v2가 없어요')
  freshStack()
  for (const user of ['iddocker', 'idadmin']) {
    greet('one')
    const { actions, apply } = await redeploying(t, user)
    await actions()
    const before = inspected('idrstack-web-1', '{{.Id}}')
    greet('other')
    const run = await apply()
    assert.equal(run.status, 'failed')
    assert.match(run.message!, /그사이 파일이 바뀌었어요/)
    assert.equal(inspected('idrstack-web-1', '{{.Id}}'), before)
  }
})

for (const user of ['iddocker', 'idnopass', 'idadmin']) {
  test(`${user}: compose가 도는 중에 연결이 끊겨도 서버에서 끝까지 한다`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    freshStack({ stubborn: true })
    const { actions, redeploys, ended, cut, live, connection } = await redeploying(t, user)
    greet('late')
    assert.equal((await actions())['web'], 'config')
    assert.deepEqual(await redeploys.start('a', 'idrstack'), { state: 'started' })
    // 옛 컨테이너를 멈추는 5초 사이
    await sleep(1000)
    connection.close()
    await cut()
    assert.equal(redeploys.run('a', 'idrstack')?.status, 'running')
    // 다시 붙어 바로 누르면 아직 도는 중이라고 한다
    const again = await redeploying(t, user)
    assert.deepEqual(await again.redeploys.check('a', 'idrstack'), { state: 'refused', why: 'busy' })
    // 앱은 다시 붙어 남은 출력과 결과를 이어 받는다 (docker 그룹과 root)
    live.reader = again.reader
    redeploys.sync()
    const run = await ended()
    assert.equal(run.status, 'done', JSON.stringify(run))
    assert.ok(run.lines.some((line) => /web/.test(line)), run.lines.join('\n'))
    const recreated = (): boolean => {
      try {
        return inspected('idrstack-web-1', '{{.State.Status}} {{json .Config.Env}}').startsWith('running') && inspected('idrstack-web-1', '{{json .Config.Env}}').includes('GREETING=late')
      } catch {
        return false
      }
    }
    assert.ok(await untilTrue(recreated, 60_000), docker('ps', '-a', '--filter', 'label=com.docker.compose.project=idrstack'))
    assert.ok(await untilTrue(() => temps() === '', 20_000), temps())
  })
}

/** 우리 스택의 `up -d`가 아직 도는지. 끝난 뒤 지우기를 기다리는 셸(infradesk-compose.)은 아니다 */
const composing = (): boolean =>
  root(`for f in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < "$f"; echo; done 2>/dev/null | grep '[c]ompose .*-p idrstack .*up -d' | grep -v '[i]nfradesk-compose' || true`).trim() !== ''

for (const user of ['idnopass', 'idadmin']) {
  test(`${user}: root로 도는 중에 끊겨도 임시 폴더를 지우지 않고, 그 이름이 링크를 넣은 폴더로 바뀌어도 따라가지 않는다`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    const victim = '/root/idr-victim'
    t.after(() => root(`rm -rf ${victim} ${victim}-dir /tmp/infradesk-compose.*`))
    for (const swap of [false, true]) {
      freshStack({ stubborn: true })
      assert.ok(await untilTrue(() => temps() === '', 20_000), temps())
      const { actions, redeploys, cut, connection } = await redeploying(t, user)
      greet(`cut-${swap}`)
      await actions()
      assert.deepEqual(await redeploys.start('a', 'idrstack'), { state: 'started' })
      await sleep(1000)
      const dir = temps()
      assert.ok(dir && composing(), `도는 중이 아니에요 ${dir}`)
      connection.close()
      await cut()
      if (swap) {
        root(`printf keep > ${victim}; rm -rf ${victim}-dir; mkdir ${victim}-dir`)
        root(`rm -rf ${dir} && mkdir ${dir} && ln -s ${victim} ${dir}/rc.tmp && ln -s ${victim}-dir ${dir}/rc && ln -s ${victim} ${dir}/out`)
        assert.ok(await untilTrue(() => !composing(), 60_000))
        await sleep(5000)
        assert.equal(root(`cat ${victim}; ls -A ${victim}-dir`).trim(), 'keep')
        assert.equal(root(`ls ${dir}`).trim().split(/\s+/).sort().join(' '), 'out rc rc.tmp')
        root(`rm -rf ${dir}`)
      } else {
        while (composing()) {
          // 폴더를 먼저 보고 그 뒤에도 도는 중이면, 도는 중에 지운 것이다
          const there = temps() !== ''
          assert.ok(there || !composing(), '도는 중에 지웠어요')
          await sleep(100)
        }
        assert.ok(await untilTrue(() => temps() === '', 20_000), temps())
      }
    }
  })
}

test('권한 없는 계정: 맞는 비밀번호만 통과한다 (진짜 sudo의 글)', { skip: off }, async (t) => {
  const { reader, admin } = await ready(t, 'idplain')
  if (/sudo-rs/i.test(root('sudo --version 2>&1 | head -n 1'))) {
    // sudo-rs는 묻지 않고 거절한다. 확인할 비밀번호가 없어 확인 창이고, 비밀번호는 보내지 않는다
    assert.equal(await reader.proofKind(), 'confirm')
    assert.equal(await reader.prove(Buffer.from(SUDO_PASSWORD), () => true), 'noask')
  } else {
    assert.equal(await reader.proofKind(), 'password')
    await assert.rejects(reader.prove(Buffer.from('idr-wrong-password'), () => true))
    assert.equal(await reader.prove(Buffer.from(SUDO_PASSWORD), () => true), 'ok')
  }
  assert.equal(admin.remembered('a'), false)
})

test('셸의 변수로 띄운 스택은 그 이름을 알리고 값은 어디에도 없다', { skip: off }, async (t) => {
  if (!composeV2()) return t.skip('compose v2가 없어요')
  freshStack({ shellVar: true })
  root(`cd ${STACK} && IDR_FROM_SHELL=idr-secret-shell docker compose -p idrstack up -d 2>&1`)
  for (const user of ['iddocker', 'idadmin']) {
    const { redeploys, logged } = await redeploying(t, user)
    const got = await redeploys.check('a', 'idrstack')
    assert.ok(got.state === 'ok', JSON.stringify(got))
    assert.deepEqual(got.plan.unset, ['IDR_FROM_SHELL'])
    assert.equal(got.plan.services.find((s) => s.name === 'web')?.action, 'config')
    assert.ok(!JSON.stringify([got, logged]).includes('idr-secret-shell'))
  }
})

// Ubuntu의 일반 계정은 umask 002라 파일이 664, 폴더가 775다. 그 그룹에 나 말고 아무도 없을 때만 받는다
test('root로 돌릴 때: 나만 있는 그룹이 쓸 수 있는 파일은 받고, 다른 구성원이 있으면 받지 않는다', { skip: off }, async (t) => {
  if (!composeV2()) return t.skip('compose v2가 없어요')
  freshStack()
  const own = (group: string): void => void root(`chown -R idadmin:${group} ${STACK} && chmod 775 ${STACK} && chmod 664 ${STACK}/compose.yml ${STACK}/.env`)
  t.after(() => root(`chown -R root:root ${STACK} && chmod 755 ${STACK} && chmod 644 ${STACK}/compose.yml ${STACK}/.env || echo '권한을 되돌리지 못했어요'`))
  const group = root('id -gn idadmin').trim()
  const state = async (): Promise<string> => {
    const got = await (await redeploying(t, 'idadmin')).redeploys.check('a', 'idrstack')
    return got.state === 'refused' ? got.why : got.state
  }
  own(group)
  // 계정과 같은 이름의 그룹을 만드는 배포판에서만 받는다
  assert.equal(await state(), group === 'idadmin' ? 'ok' : 'unsafe')
  if (group !== 'idadmin') return
  root(`adduser idplain ${group} 2>/dev/null || usermod -aG ${group} idplain`)
  // busybox에는 gpasswd가 없고 deluser는 그룹에서 빼지 못한다. 뒷정리가 실패하면 뒤의 것(연결 닫기)이 안 돌아 시험이 끝나지 않는다
  t.after(() => root(`gpasswd -d idplain ${group} 2>/dev/null || delgroup idplain ${group} 2>/dev/null || deluser idplain ${group} 2>/dev/null || echo '그룹에서 빼지 못했어요'`))
  assert.equal(await state(), 'unsafe')
})

test('삭제: 켜진 것과 잠깐 멈춘 것은 docker가 거절하고, 멈춘 것을 지워도 이름 있는 볼륨과 없는 볼륨이 남는다', { skip: off }, async (t) => {
  for (const user of ['iddocker', 'idnopass', 'idadmin']) {
    const name = `idr-gone-${user}`
    const named = `idr-gone-vol-${user}`
    run(name, ['-v', `${named}:/named`, '-v', '/anon'], 'sleep', '900')
    const anon = docker('inspect', '--format', '{{range .Mounts}}{{if eq .Destination "/anon"}}{{.Name}}{{end}}{{end}}', name)
    assert.match(anon, /^[0-9a-f]{64}$/)
    t.after(() => {
      try {
        docker('volume', 'rm', named, anon)
      } catch {
        // 시험이 만들기 전에 끝난 것
      }
    })
    const { reader, admin, logged } = await ready(t, user)
    if (user === 'idadmin') assert.equal((await reader.unlock(Buffer.from(SUDO_PASSWORD), () => true)).state, 'ok')
    const id = byName(await reader.list(), name).id
    const remove = () => reader.change({ change: 'remove', id, name })
    const refused = { state: 'failed', message: '켜져 있어서 지우지 못했어요' }
    assert.deepEqual(await remove(), refused, user)
    docker('pause', name)
    assert.deepEqual(await remove(), refused, user)
    docker('unpause', name)
    docker('stop', '-t', '1', name)
    assert.deepEqual(await remove(), { state: 'done' }, user)
    assert.equal(docker('ps', '-aq', '--filter', `name=^${name}$`), '')
    const volumes = docker('volume', 'ls', '-q').split('\n')
    assert.ok(volumes.includes(named) && volumes.includes(anon), `${user}: 볼륨이 지워졌어요`)
    assert.ok(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE))
    assert.ok(!JSON.stringify(logged).includes(SUDO_PASSWORD))
    admin.forgetAll()
  }
})

test('비밀값: docker 그룹이면서 sudo 비밀번호가 있는 계정도 비밀번호를 확인한다. 묻지 않는 sudo는 확인 창', { skip: off }, async (t) => {
  const gid = root('stat -c %g /var/run/docker.sock').trim()
  const group = root(`awk -F: -v g=${gid} '$3 == g { print $1; exit }' /etc/group`).trim()
  run('idr-secret', ['-e', 'API_TOKEN=idr-secret-env'], 'sleep', '900')
  const view = async (user: string) => {
    const made = await ready(t, user)
    const id = byName(await made.reader.list(), 'idr-secret').id
    const views = createEnvViews({
      read: async (_server, one, wanted, quiet) => {
        const got = await made.reader.env(one, wanted, quiet)
        return got.state === 'ok' ? { ...got, compose: false } : got
      },
      mask: () => true,
      proof: () => ({ name: 'idr-secret', kind: () => made.reader.proofKind(), prove: (password, wanted) => made.reader.prove(password, wanted) }),
      note: () => {}
    })
    t.after(() => views.clear())
    const opened = await views.open(1, 'a', id)
    assert.ok(opened.state === 'ok', JSON.stringify(opened))
    const at = opened.rows.find((row) => row.name === 'API_TOKEN')!.at
    return {
      ...made,
      ask: () => views.ask(1, 'a', id),
      unlock: (password?: string) => views.unlock(1, 'a', id, password === undefined ? undefined : Buffer.from(password)),
      value: () => views.reveal(1, 'a', id, at)
    }
  }

  const nopass = await view('idnopass')
  assert.equal(await nopass.ask(), 'confirm')
  assert.equal(nopass.value(), undefined)
  assert.equal((await nopass.unlock()).state, 'ok')
  assert.equal(nopass.value(), 'idr-secret-env')

  root(`adduser idadmin ${group} 2>/dev/null || usermod -aG ${group} idadmin`)
  t.after(() => root(`gpasswd -d idadmin ${group} 2>/dev/null || delgroup idadmin ${group} 2>/dev/null || echo '그룹에서 빼지 못했어요'`))
  // 새 연결이라 그룹이 붙는다: sudo 없이 읽는 계정이다
  const admin = await view('idadmin')
  assert.equal(await admin.ask(), 'password')
  assert.equal((await admin.unlock()).state, 'failed')
  assert.equal((await admin.unlock('wrong-password')).state, 'failed')
  assert.equal(admin.value(), undefined)
  assert.equal((await admin.unlock(SUDO_PASSWORD)).state, 'ok')
  assert.equal(admin.value(), 'idr-secret-env')
  assert.equal(admin.admin.remembered('a'), false)
  assert.ok(!JSON.stringify(admin.logged).includes(SUDO_PASSWORD))
  quiet(admin.logged, nopass.logged)
})

// 컨테이너가 없는 compose 파일 띄우기
const UP = '/srv/idr-up'
const upTarget = (dir: string) => ({ workingDir: dir, files: [`${dir}/compose.yml`], envFiles: [] as string[] })
async function bringing(t: TestContext, user: string) {
  const made = await ready(t, user)
  if (user === 'idadmin') assert.equal((await made.reader.unlock(Buffer.from(SUDO_PASSWORD), () => true)).state, 'ok')
  const watch = { compose: () => made.reader, serverKey: () => 'one', busyIn: () => false, mark: () => {}, view: () => ({ containers: [] }), reread: async () => true } as unknown as ContainersWatch
  const redeploys = createRedeploys({ watch: () => watch, changed: () => {} })
  /** 띄우고 끝날 때까지 */
  const up = async (project: string, ticket: string): Promise<ComposeRun> => {
    assert.deepEqual(await redeploys.start('a', project, ticket), { state: 'started' })
    await untilTrue(() => redeploys.run('a', project)?.status !== 'running', 120_000)
    const run = redeploys.run('a', project)!
    console.log(user, JSON.stringify(run))
    redeploys.dismiss('a', project)
    return run
  }
  return { ...made, redeploys, up }
}
const ofProject = (project: string): string[] => docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`).split('\n').filter(Boolean)

/** named면 파일에 name을 적는다. 아니면 폴더 이름이 project */
function upStack(dir: string, named?: string): void {
  root(`mkdir -p ${dir} && chmod 755 ${UP} ${dir}`)
  put(`${dir}/compose.yml`, `${named ? `name: ${named}\n` : ''}services:\n  web:\n    image: ${IMAGE}\n    command: sleep 900\n    labels: ['${LABEL}']\n    environment:\n      DB_PASSWORD: idr-secret-env\n`)
  root(`chmod 644 ${dir}/compose.yml`)
}

function upClean(t: TestContext, ...projects: string[]): void {
  t.after(() => {
    for (const project of projects) {
      const left = ofProject(project)
      if (left.length) docker('rm', '-f', ...left)
      try {
        docker('network', 'rm', `${project}_default`)
      } catch {
        // 없는 것
      }
    }
    root(`rm -rf ${UP}`)
  })
}

for (const user of ['iddocker', 'idnopass', 'idadmin']) {
  test(`${user}: 컨테이너가 없는 compose 파일을 띄운다. name이 있는 것과 없는 것, down 뒤에 다시`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    upClean(t, 'idrnamed', 'idrplain')
    for (const [dir, name, project] of [[`${UP}/one`, 'idrnamed', 'idrnamed'], [`${UP}/idrplain`, undefined, 'idrplain']] as const) {
      upStack(dir, name)
      const { redeploys, up, logged } = await bringing(t, user)
      for (let round = 0; round < 2; round++) {
        const got = await redeploys.checkFile('a', upTarget(dir))
        assert.ok(got.state === 'ok', `${user}: ${JSON.stringify(got)}`)
        assert.deepEqual([got.plan.project, got.plan.fresh, got.plan.services], [project, true, [{ name: 'web', action: 'create' }]])
        assert.equal((await up(project, got.plan.ticket)).status, 'done')
        assert.equal(ofProject(project).length, 1)
        root(`cd ${dir} && docker compose -p ${project} down 2>&1`)
      }
      assert.ok(!JSON.stringify(logged).includes('idr-secret-env'))
    }
    assert.equal(temps(), '')
  })

  test(`${user}: 남의 파일이나 폴더, 같은 이름의 다른 스택은 띄우지 않는다`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    upClean(t, 'idrtaken')
    const { redeploys } = await bringing(t, user)
    upStack(`${UP}/a`, 'idrtaken')
    upStack(`${UP}/b`, 'idrtaken')
    // 남의 파일, 남의 폴더
    root(`chown idplain ${UP}/a/compose.yml`)
    assert.deepEqual(await redeploys.checkFile('a', upTarget(`${UP}/a`)), { state: 'refused', why: 'owner', file: `${UP}/a/compose.yml` })
    root(`chown root ${UP}/a/compose.yml && chown idplain ${UP}/a`)
    assert.deepEqual(await redeploys.checkFile('a', upTarget(`${UP}/a`)), { state: 'refused', why: 'owner', file: `${UP}/a`, folder: true })
    root(`chown root ${UP}/a`)
    assert.equal(ofProject('idrtaken').length, 0)
  })

  test(`${user}: 확인한 뒤에 생긴 같은 이름의 다른 스택은 건드리지 않는다`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    upClean(t, 'idrtaken')
    const { redeploys, up } = await bringing(t, user)
    upStack(`${UP}/a`, 'idrtaken')
    upStack(`${UP}/b`, 'idrtaken')

    const first = await redeploys.checkFile('a', upTarget(`${UP}/a`))
    assert.ok(first.state === 'ok', JSON.stringify(first))
    // 확인한 뒤에 다른 파일의 같은 이름이 생긴다
    root(`cd ${UP}/b && docker compose up -d 2>&1`)
    const theirs = ofProject('idrtaken')
    assert.equal((await up('idrtaken', first.plan.ticket)).status, 'failed')
    assert.deepEqual(ofProject('idrtaken'), theirs)
    assert.deepEqual(await redeploys.checkFile('a', upTarget(`${UP}/a`)), { state: 'refused', why: 'taken' })
  })
}

// 배포판마다의 find로(alpine은 busybox)
test('compose 파일 찾기: 깊이, 빼는 폴더, 바로 가기, 없는 파일', { skip: off }, async (t) => {
  upClean(t)
  for (const dir of ['app', 'a/b', 'a/b/c', 'node_modules/x', '.hidden']) root(`mkdir -p ${UP}/${dir} && touch ${UP}/${dir}/compose.yml`)
  root(`touch ${UP}/app/compose.override.yml && ln -s compose.yml ${UP}/app/docker-compose.yml && chmod -R 755 ${UP}`)
  const { reader } = await bringing(t, 'iddocker')
  const answer = await reader.find(composeFindScript({ roots: [{ path: UP, depth: 3 }], skipHome: [] }, [`${UP}/gone/compose.yml`, `${UP}/app/compose.yml`]))
  const found = readFound(answer!)!
  assert.deepEqual([[...found.files].sort(), found.more, found.missing], [[`${UP}/a/b/compose.yml`, `${UP}/app/compose.override.yml`, `${UP}/app/compose.yml`], false, [0]])
})

/** env-file의 한 줄은 = 뒤를 그대로 받는다: 공백, =, #, 따옴표, 한글 */
const VALUES = { SPACED: ' idr-run-secret with space ', EQUALS: 'idr-run-secret=a=b', HASH: '#idr-run-secret # tail', QUOTED: `"idr-run-secret" 'q' \\ $HOME`, KOREAN: 'idr-run-secret 한글 값' }

test('따로 띄우기: 환경변수의 값·포트·볼륨·네트워크 둘, 실패하면 남는 것이 없다. docker 그룹과 묻지 않는 sudo', { skip: off }, async (t) => {
  const tidy = (): void => {
    for (const args of [['rm', '-f', '-v', 'idr-made', 'idr-clash', 'idr-old'], ['volume', 'rm', 'idr-made-data'], ['network', 'rm', 'idr-net-a', 'idr-net-b']]) {
      try {
        docker(...args)
      } catch {
        // 없는 것
      }
    }
  }
  tidy()
  t.after(tidy)
  docker('network', 'create', 'idr-net-a')
  docker('network', 'create', 'idr-net-b')
  for (const user of ['iddocker', 'idnopass']) {
    const { reader, logged } = await ready(t, user)
    const spec: RunSpec = {
      name: 'idr-made',
      ports: [{ host: '18090', container: '80', proto: 'tcp', ip: '127.0.0.1' }],
      mounts: [{ source: 'idr-made-data', target: '/data', readonly: false }],
      env: Object.keys(VALUES).map((name) => ({ name, value: '…' })),
      networks: ['idr-net-a', 'idr-net-b'],
      restart: 'unless-stopped',
      command: 'sleep 900'
    }
    const env = (): Buffer => Buffer.from(Object.entries(VALUES).map(([name, value]) => `${name}=${value}\n`).join(''), 'utf8')
    const made = await reader.create({ spec, image: IMAGE }, env(), 'docker run idr-made')
    assert.ok(made.state === 'done', `${user}: ${JSON.stringify(made)}`)
    const inspected = JSON.parse(docker('inspect', 'idr-made'))[0]
    for (const [name, value] of Object.entries(VALUES)) assert.ok(inspected.Config.Env.includes(`${name}=${value}`), `${user}: ${name}`)
    assert.equal(inspected.State.Status, 'running')
    assert.deepEqual(Object.keys(inspected.NetworkSettings.Networks).sort(), ['idr-net-a', 'idr-net-b'])
    assert.deepEqual(inspected.HostConfig.PortBindings, { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '18090' }] })
    assert.deepEqual([inspected.Mounts[0].Name, inspected.Mounts[0].Destination], ['idr-made-data', '/data'])

    // 같은 포트: 시작에서 실패하고, 만든 것을 지운다. 같은 이름: 남의 것은 두고
    const before = docker('ps', '-aq', '--no-trunc').split('\n').sort()
    const clash = await reader.create({ spec: { ...spec, name: 'idr-clash', networks: [], mounts: [] }, image: IMAGE }, env(), 'docker run idr-clash')
    assert.ok(clash.state === 'failed', `${user}: ${JSON.stringify(clash)}`)
    const taken = await reader.create({ spec, image: IMAGE }, env(), 'docker run idr-made')
    assert.ok(taken.state === 'failed', `${user}: ${JSON.stringify(taken)}`)
    assert.deepEqual(docker('ps', '-aq', '--no-trunc').split('\n').sort(), before)
    assert.ok(!JSON.stringify([logged, clash, taken]).includes('idr-run-secret'))
    docker('rm', '-f', '-v', 'idr-made')
  }
})

test('지우기 전에 읽는 것: 진짜 docker의 틀에서 환경변수는 이름만, 채우지 못하는 것은 낱말만', { skip: off }, async (t) => {
  const tidy = (): void => {
    try {
      docker('rm', '-f', '-v', 'idr-old')
    } catch {
      // 없는 것
    }
  }
  tidy()
  t.after(tidy)
  run('idr-old', ['-e', 'MINE=idr-run-secret', '-p', '127.0.0.1:18091:80', '--memory', '64m', '--cap-add', 'NET_ADMIN', '--add-host', 'x:127.0.0.1'], 'sleep', '900')
  for (const user of ['iddocker', 'idnopass']) {
    const { reader, logged } = await ready(t, user)
    const got = await reader.revival(docker('inspect', '--format', '{{.Id}}', 'idr-old'))
    assert.ok(got, user)
    assert.deepEqual(got.env, ['MINE'])
    assert.equal(got.command, true)
    assert.deepEqual([...got.missing].sort(), ['add-host', 'cap-add', 'memory'], user)
    assert.deepEqual(got.ports, [{ container: 80, proto: 'tcp', ip: '127.0.0.1', host: '18091' }])
    assert.ok(!JSON.stringify([got, logged]).includes('idr-run-secret'))
  }
})

const BUILD = '/srv/idr-build'

for (const user of ['iddocker', 'idnopass', 'idadmin']) {
  test(`${user}: compose를 새로 빌드해서 띄우고, 저장소에서 새로 받아 띄운다`, { skip: off }, async (t) => {
    if (!composeV2()) return t.skip('compose v2가 없어요')
    const clean = (): void => {
      const left = ofProject('idrbuild')
      if (left.length) docker('rm', '-f', ...left)
      for (const args of [['network', 'rm', 'idrbuild_default'], ['image', 'rm', '-f', 'idr-built:latest']]) {
        try {
          docker(...args)
        } catch {
          // 없는 것
        }
      }
      root(`rm -rf ${BUILD}`)
    }
    clean()
    t.after(clean)
    root(`mkdir -p ${BUILD} && chmod 755 ${BUILD}`)
    const write = (word: string): void => put(`${BUILD}/Dockerfile`, `FROM ${IMAGE}\nRUN echo ${word} > /built\n`)
    write('one')
    put(`${BUILD}/compose.yml`, `name: idrbuild\nservices:\n  web:\n    build: .\n    image: idr-built:latest\n    command: sleep 900\n    labels: ['${LABEL}']\n  db:\n    image: ${IMAGE}\n    command: sleep 900\n    labels: ['${LABEL}']\n`)
    root(`chmod 644 ${BUILD}/compose.yml ${BUILD}/Dockerfile`)
    const { redeploys } = await bringing(t, user)
    const up = async (options: { pull: boolean; build: boolean }): Promise<ComposeRun> => {
      const got = await redeploys.check('a', 'idrbuild')
      const plan = got.state === 'ok' ? got : await redeploys.checkFile('a', upTarget(BUILD))
      assert.ok(plan.state === 'ok', `${user}: ${JSON.stringify([got, plan])}`)
      assert.deepEqual([plan.plan.builds, plan.plan.canPull], [['web'], true])
      assert.deepEqual(await redeploys.start('a', 'idrbuild', plan.plan.ticket, options), { state: 'started' })
      await untilTrue(() => redeploys.run('a', 'idrbuild')?.status !== 'running', 180_000)
      const run = redeploys.run('a', 'idrbuild')!
      console.log(user, JSON.stringify(run))
      redeploys.dismiss('a', 'idrbuild')
      assert.equal(run.status, 'done', JSON.stringify(run))
      return run
    }
    const built = (): string => docker('exec', 'idrbuild-web-1', 'cat', '/built')
    await up({ pull: false, build: true })
    assert.equal(built(), 'one')
    write('two')
    await up({ pull: false, build: false })
    assert.equal(built(), 'one')
    await up({ pull: false, build: true })
    assert.equal(built(), 'two')
    // 받을 수 없는 것을 빌드하는 서비스가 있어도 --pull always가 되는지
    assert.match((await up({ pull: true, build: true })).command, /up -d --pull always --build$/)
    assert.equal(temps(), '')
  })
}

for (const user of ['iddocker', 'idadmin']) {
  test(`${user}: 이미지를 받는다. 없는 이름은 까닭을 말한다`, { skip: off }, async (t) => {
    const { reader, logged } = await bringing(t, user)
    const watch = { compose: () => reader, serverKey: () => 'one' } as unknown as ContainersWatch
    const pulls = createPulls({ watch: () => watch, changed: () => {} })
    const pull = async (image: string): Promise<PullRun> => {
      assert.deepEqual(await pulls.start('a', image), { state: 'started' })
      const now = (): PullRun => pulls.list('a').find((one) => one.image === image)!
      await untilTrue(() => now().status !== 'running', 120_000)
      console.log(user, JSON.stringify(now()))
      return now()
    }
    assert.equal((await pull(IMAGE)).status, 'done')
    const missing = await pull('alpine:idr-no-such-tag')
    assert.equal(missing.status, 'failed')
    assert.match(missing.message!, /^받을 수 없는 이미지예요/)
    assert.ok(logged.some((entry) => entry.command === `docker pull ${IMAGE}`))
  })
}

test('띄우기가 시작에 실패해도 이름 있는 볼륨과 이름 없는 볼륨(64자)의 내용은 남는다', { skip: off }, async (t) => {
  let anonymous = ''
  const tidy = (): void => {
    for (const args of [['rm', '-f', 'idr-holder', 'idr-keeper'], ['volume', 'rm', 'idr-keep'], ...(anonymous ? [['volume', 'rm', anonymous]] : [])]) {
      try {
        docker(...args)
      } catch {
        // 없는 것
      }
    }
  }
  tidy()
  t.after(tidy)
  docker('volume', 'create', 'idr-keep')
  anonymous = docker('volume', 'create')
  assert.match(anonymous, /^[0-9a-f]{64}$/)
  const read = (volume: string): string => docker('run', '--rm', '-v', `${volume}:/v`, IMAGE, 'cat', '/v/kept')
  for (const volume of ['idr-keep', anonymous]) docker('run', '--rm', '-v', `${volume}:/v`, IMAGE, 'sh', '-c', 'echo idr-data > /v/kept')
  run('idr-holder', ['-p', '127.0.0.1:18092:80'], 'sleep', '900')
  for (const user of ['iddocker', 'idnopass']) {
    const { reader } = await ready(t, user)
    const spec: RunSpec = {
      name: 'idr-keeper',
      ports: [{ host: '18092', container: '80', proto: 'tcp', ip: '127.0.0.1' }],
      mounts: [{ source: 'idr-keep', target: '/named', readonly: false }, { source: anonymous, target: '/anonymous', readonly: false }],
      env: [],
      networks: [],
      restart: 'no',
      command: 'sleep 900'
    }
    const clash = await reader.create({ spec, image: IMAGE }, Buffer.alloc(0), 'docker run idr-keeper')
    assert.ok(clash.state === 'failed', `${user}: ${JSON.stringify(clash)}`)
    assert.equal(docker('ps', '-aq', '--filter', 'name=^/idr-keeper$'), '')
    assert.deepEqual([read('idr-keep'), read(anonymous)], ['idr-data', 'idr-data'])
  }
})

// [띄우기]가 안 될 때의 말을 어느 칸으로 옮기는지는 docker의 글에 달렸다. 배포판의 진짜 글을 기록에 남긴다
test('띄우기의 실패: 없는 폴더, 같은 이름, 없는 네트워크, 없는 이미지, 다른 프로그램이 쓰는 포트는 그 칸의 말이 된다', { skip: off }, async (t) => {
  const tidy = (): void => {
    for (const name of ['idr-trouble', 'idr-named', 'idr-listener']) {
      try {
        docker('rm', '-f', name)
      } catch {
        // 없는 것
      }
    }
  }
  tidy()
  t.after(tidy)
  run('idr-named', [], 'sleep', '900')
  // 컨테이너가 아닌 것처럼 서버의 포트를 잡고 있는 프로그램
  run('idr-listener', ['--network', 'host'], 'sh', '-c', 'while true; do nc -l -p 18093; done')
  await sleep(1000)
  const base: RunSpec = { name: 'idr-trouble', ports: [], mounts: [], env: [], networks: [], restart: 'no', command: 'sleep 900' }
  const cases: readonly (readonly [string, Partial<RunSpec>, string, string | undefined])[] = [
    ['폴더', { mounts: [{ source: '/idr-no-such-folder', target: '/x', readonly: false }] }, IMAGE, 'mount.0'],
    ['이름', { name: 'idr-named' }, IMAGE, 'name'],
    ['네트워크', { networks: ['idr-no-such-net'] }, IMAGE, 'network'],
    ['이미지', {}, 'alpine:idr-no-such-tag', undefined],
    ['포트', { ports: [{ host: '18093', container: '80', proto: 'tcp', ip: '' }] }, IMAGE, 'port.0']
  ]
  for (const user of ['iddocker', 'idnopass']) {
    const { reader } = await ready(t, user)
    for (const [what, over, image, field] of cases) {
      const got = await reader.create({ spec: { ...base, ...over }, image }, Buffer.alloc(0), 'docker run')
      console.log(user, what, JSON.stringify(got))
      assert.ok(got.state === 'failed', `${what}: ${JSON.stringify(got)}`)
      assert.deepEqual(Object.keys(got.errors ?? {}), field ? [field] : [], `${what}: ${got.message}`)
      assert.match(got.message ?? '', /[가-힣]/, `${what}: ${got.message}`)
      assert.doesNotMatch(got.message ?? '', /[0-9a-f]{64}/)
      assert.equal(docker('ps', '-aq', '--filter', 'name=^/idr-trouble$'), '')
    }
  }
})

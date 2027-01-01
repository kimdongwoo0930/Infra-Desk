// 진짜 sshd(127.0.0.1)와 가짜 docker로 처음부터 끝까지. 이 컴퓨터의 docker와 sudo는 부르지 않는다:
// docker를 찾는 곳은 임시 폴더뿐이고 sudo는 가짜의 절대 경로다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, symlinkSync } from 'node:fs'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import ssh2 from 'ssh2'
import { trusted } from '../../src/main/commands/containers/common/frame'
import { dockerPlaces } from '../../src/main/commands/containers/places'
import { createContainerReader, type ContainerReaderOptions } from '../../src/main/containers/reader'
import { createRest } from '../../src/main/containers/rest'
import { failuresOnly } from '../../src/main/log/failuresOnly'
import type { CommandEntry } from '../../src/main/log/record'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import { openVerified } from '../../src/main/ssh/connection/client'
import type { Server } from '../../src/shared/models/server'
import { fakeCommand } from '../helpers/fake-command'
import { fakeDocker } from '../helpers/fake-docker'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { ID, line } from './samples'

const skip = skipSshd || process.platform === 'win32'

async function setup(t: TestContext, { mode = 'password' as SudoMode, ...more }: { mode?: SudoMode } & Partial<ContainerReaderOptions> = {}) {
  const docker = fakeDocker()
  const server = await practiceSshd(t)
  const socket = connect(server.port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  const opened = await openVerified({ socket, username: userInfo().username, algorithms: ['ssh-ed25519'], hostVerifier: () => true, signal: AbortSignal.timeout(5000) })
  assert.ok(opened.ok)
  t.after(() => opened.connection.close())
  const key = ssh2.utils.parseKey(server.key.private) as ssh2.ParsedKey
  assert.ok((await opened.connection.login({ want: 'publickey', provide: async () => ({ type: 'publickey', key }), signal: AbortSignal.timeout(5000) })).ok)

  const sudo = fakeSudo(mode)
  // 가짜 sudo 뒤에서는 가짜 id가 0이라고 답한다. 가짜 sudo는 권한을 올리지 않는다
  const raised = fakeCommand(join(docker.top, 'raised-sudo'), `IDR_FAKE_ROOT=1; export IDR_FAKE_ROOT\nexec '${sudo.path}' "$@"\n`)
  const logged: CommandEntry[] = []
  const log = { record: (entry: CommandEntry) => void logged.push(entry) }
  const admin = createAdmin({ sudo: raised, log, waitMs: 5000 })
  t.after(() => admin.forgetAll())
  const saved = { id: 'a', name: 'practice', host: '127.0.0.1', port: server.port, user: userInfo().username } as Server
  const reader = createContainerReader({ server: saved, connection: opened.connection, places: docker.places, admin, log: failuresOnly(log), ...more })
  t.after(() => reader.close())
  return { docker, sudo, reader, logged }
}

const listed = (docker: ReturnType<typeof fakeDocker>, ...lines: string[]): void => {
  docker.put('ids', lines.map((_, n) => `${ID(n + 1)}\n`).join(''))
  docker.put('inspect', lines.map((one) => `${one}\n`).join(''))
}

test('찾을 곳을 주지 않으면 만들지 않는다', () => {
  assert.throws(() => createContainerReader({} as ContainerReaderOptions), /찾을 곳/)
  assert.throws(() => createContainerReader({ places: { ...dockerPlaces(false), dirs: [] } } as unknown as ContainerReaderOptions), /찾을 곳/)
})

test('없음: 찾아본 곳을 알려주고, Podman만 있거나 docker가 podman의 흉내면 podman', { skip }, async (t) => {
  const { docker, reader } = await setup(t)
  assert.deepEqual(await reader.list(), { state: 'none', searched: ['PATH', docker.at('system')] })
  docker.install('path', 'podman')
  assert.deepEqual(await reader.list(), { state: 'podman' })
  docker.install('system')
  docker.put('flag', 'podman version 5.0.0\n')
  assert.deepEqual(await reader.list(), { state: 'podman' })
  // 흉내인 것은 그 뒤로 부르지 않는다
  assert.deepEqual(docker.calls().map((call) => call.split('|')[2]), ['--version'])
})

test('꺼짐, 다른 컴퓨터, 알 수 없는 오류', { skip }, async (t) => {
  const { docker, reader, logged } = await setup(t)
  docker.install()
  docker.put('error', 'SECRET-ERROR Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n')
  assert.deepEqual(await reader.list(), { state: 'down' })
  docker.put('error', 'SECRET-ERROR something else\n')
  assert.deepEqual(await reader.list(), { state: 'failed', why: 'failed' })
  docker.remove('error')
  docker.context('ssh://me@elsewhere')
  assert.deepEqual(await reader.list(), { state: 'remote', over: 'ssh' })
  docker.context('tcp://192.168.0.9:2376')
  assert.deepEqual(await reader.usage(), { state: 'remote', over: 'tcp' })
  // 다른 컴퓨터를 볼 때는 버전도 묻지 않는다
  const after = docker.calls().slice(docker.calls().findLastIndex((call) => call.includes('--version')))
  assert.equal(after.length, 2, after.join('\n'))
  assert.doesNotMatch(JSON.stringify(logged.map((entry) => ({ ...entry, command: '' }))), /SECRET-ERROR|elsewhere/)
})

test('됨: 목록과 사용량, 기억한 소켓만 쓰고 context가 바뀌어도 따라가지 않는다', { skip }, async (t) => {
  const { docker, reader, logged } = await setup(t)
  docker.install('path')
  docker.context('unix:///home/me/.docker/run/docker.sock')
  assert.deepEqual(await reader.list(), { state: 'ok', client: '29.1.0', server: '29.0.4', root: false, containers: [] })
  listed(docker, line(1, { project: 'shop', service: 'web' }), line(2, { state: 'exited', exit: 1 }))
  docker.context('ssh://me@elsewhere')
  const got = await reader.list()
  assert.ok(got.state === 'ok')
  assert.deepEqual(got.containers.map((c) => [c.id, c.name, c.state, c.exitCode]), [[ID(1), 'app-1', 'running', 0], [ID(2), 'app-2', 'exited', 1]])
  docker.put('stats', `s ${ID(1)} 10.00% 10MiB / 1GiB\n`)
  const used = await reader.usage()
  assert.ok(used.state === 'ok' && used.usage[0]!.memoryBytes === 10 * 1024 ** 2 && used.usage[0]!.cpuPercent! > 0, JSON.stringify(used))
  const calls = docker.calls().map((call) => call.split('|')[2]!)
  assert.equal(calls.filter((call) => call.startsWith('context')).length, 1)
  assert.ok(calls.filter((call) => call.startsWith('-H')).every((call) => call.startsWith('-H unix:///home/me/.docker/run/docker.sock ')), calls.join('\n'))
  assert.ok(calls.includes(`-H unix:///home/me/.docker/run/docker.sock ps -aq --no-trunc`))
  assert.ok(calls.some((call) => call.includes(`inspect --type container --format`)))
  // 성공은 적지 않는다
  assert.equal(logged.length, 0)
})

test('번호가 아닌 것은 inspect에 넘기지 않고, 하나가 사라져도 나머지는 나온다', { skip }, async (t) => {
  const { docker, reader } = await setup(t)
  docker.install()
  docker.put('ids', [ID(1), '$(touch /tmp/x)', '*', 'abc', ID(2)].join('\n') + '\n')
  docker.put('inspect', `${line(1)}\n`)
  docker.put('inspect-rc')
  const got = await reader.list()
  assert.ok(got.state === 'ok' && got.containers.length === 1)
  const inspect = docker.calls().join('\n')
  assert.ok(inspect.includes(`${ID(1)} ${ID(2)}`), inspect)
  assert.doesNotMatch(inspect, /touch| abc/)
})

test('이름의 글자가 이상한 소켓 경로도 글자 그대로 넘긴다', { skip }, async (t) => {
  const { docker, reader } = await setup(t)
  docker.install()
  const odd = "unix:///tmp/a b'$(touch x)`y`;z"
  docker.context(odd)
  assert.equal((await reader.list()).state, 'ok')
  assert.ok(docker.calls().some((call) => call.endsWith(`-H ${odd} ps -aq --no-trunc`)), docker.calls().join('\n'))
})

test('데몬이 죽으면 까닭을 다시 알아본다', { skip }, async (t) => {
  const { docker, reader } = await setup(t)
  docker.install()
  assert.equal((await reader.list()).state, 'ok')
  docker.put('gone')
  docker.put('error', 'Cannot connect to the Docker daemon\n')
  assert.deepEqual(await reader.list(), { state: 'down' })
  docker.remove('gone')
  docker.remove('error')
  assert.equal((await reader.list()).state, 'ok')
})

test('권한 없음: 비밀번호가 필요한 sudo는 알리기만 하고 보내지 않는다', { skip }, async (t) => {
  const { docker, sudo, reader } = await setup(t, { mode: 'password' })
  docker.install()
  docker.put('denied')
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
  assert.deepEqual(await reader.usage(), { state: 'denied', sudo: 'password' })
  assert.deepEqual(sudo.received(), [])
  // 물어본 것(-k -n)뿐이다
  assert.ok(sudo.calls().every((call) => call === '-k -n true'), sudo.calls().join('\n'))
})

test('권한 없음: sudo를 쓸 수 없으면 none, 시스템이 아닌 소켓은 sudo로 읽지 않는다', { skip }, async (t) => {
  const { docker, sudo, reader } = await setup(t, { mode: 'nopasswd' })
  docker.install()
  docker.put('denied')
  docker.context('unix:///home/me/.docker/run/docker.sock')
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'none' })
  assert.deepEqual(sudo.calls(), [])
})

test('묻지 않는 sudo: 정한 자리의 docker를 root 소켓으로, 사용자의 설정 없이. 적는 것은 처음 한 번', { skip }, async (t) => {
  const { docker, sudo, reader, logged } = await setup(t, { mode: 'nopasswd' })
  // PATH의 것이 앞서지만 root는 정한 자리의 것만
  docker.install('path')
  docker.install('system')
  docker.put('denied')
  listed(docker, line(1))
  const got = await reader.list()
  assert.ok(got.state === 'ok' && got.containers.length === 1, JSON.stringify(got))
  assert.equal(got.root, true)
  docker.put('stats', `s ${ID(1)} 1.00% 1MiB / 1GiB\n`)
  assert.equal((await reader.usage()).state, 'ok')
  await reader.list()
  const asRoot = docker.calls().filter((call) => call.startsWith('1|'))
  assert.ok(asRoot.length >= 4)
  for (const call of asRoot.filter((call) => !call.endsWith('--version'))) {
    const [, config, args] = call.split('|')
    assert.equal(config, '/var/empty/infradesk-none')
    assert.ok(args!.startsWith(`-H unix://${docker.at('root.sock')} `), call)
  }
  assert.deepEqual(sudo.received(), [])
  const labels = logged.map((entry) => entry.label)
  assert.deepEqual(labels, ['관리자 권한 확인', '관리자 권한으로 Docker 확인'])
})

test('root로는 남이 바꿀 수 있는 자리의 docker를 돌리지 않는다', { skip }, async (t) => {
  const { docker, reader } = await setup(t, { mode: 'nopasswd' })
  docker.install('system')
  docker.put('denied')
  chmodSync(docker.at('system'), 0o775)
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'none' })
  assert.deepEqual(docker.calls().filter((call) => call.startsWith('1|')), [])
  chmodSync(docker.at('system'), 0o755)
  assert.equal((await reader.list()).state, 'ok')
})

test('PATH에만 있는 docker는 root로 돌리지 않는다', { skip }, async (t) => {
  const { docker, reader } = await setup(t, { mode: 'nopasswd' })
  docker.install('path')
  docker.put('denied')
  assert.equal((await reader.list()).state, 'none')
  assert.deepEqual(docker.calls().filter((call) => call.startsWith('1|')), [])
})

test('root로 로그인하면 sudo 없이, 같은 규칙으로', { skip }, async (t) => {
  const { docker, sudo, reader } = await setup(t)
  docker.install('path')
  docker.install('system')
  docker.put('root')
  docker.context('ssh://me@elsewhere')
  const got = await reader.list()
  assert.ok(got.state === 'ok' && got.root, JSON.stringify(got))
  assert.deepEqual(sudo.calls(), [])
  assert.ok(docker.calls().every((call) => call.endsWith('--version') || call.split('|')[2]!.startsWith(`-H unix://${docker.at('root.sock')} `)), docker.calls().join('\n'))
})

test('믿을 수 있는 파일: 바로 가기를 따라가며 남이 쓸 수 있으면 아니다', { skip }, () => {
  const docker = fakeDocker()
  const real = docker.install('real')
  const ask = (path: string): boolean => {
    const script = ['set -f', ...trusted(docker.places), 'trusted "$1" && echo yes || echo no'].join('\n')
    return execFileSync('/bin/sh', ['-c', script, 'sh', path], { encoding: 'utf8' }).trim() === 'yes'
  }
  assert.ok(ask(real))
  mkdirSync(docker.at('links'))
  symlinkSync(real, docker.at('links/absolute'))
  symlinkSync('../real/docker', docker.at('links/relative'))
  symlinkSync(docker.at('real'), docker.at('links/dir'))
  symlinkSync('loop', docker.at('links/loop'))
  assert.ok(ask(docker.at('links/absolute')) && ask(docker.at('links/relative')) && ask(docker.at('links/dir/docker')))
  assert.ok(!ask(docker.at('links/loop')) && !ask(docker.at('links/none')) && !ask(docker.at('real')))
  // 바로 가기가 가리키는 쪽의 폴더를 남이 쓸 수 있다
  chmodSync(docker.at('real'), 0o757)
  assert.ok(!ask(docker.at('links/absolute')))
  chmodSync(docker.at('real'), 0o755)
  chmodSync(real, 0o775)
  assert.ok(!ask(real))
  // 다른 계정의 것
  assert.ok(!execFileSync('/bin/sh', ['-c', ['set -f', ...trusted({ ...docker.places, owners: [0], above: undefined }), 'trusted "$1" && echo yes || echo no'].join('\n'), 'sh', join(docker.top, 'real/docker')], { encoding: 'utf8' }).startsWith('yes'))
})

test('답이 늦으면 쉬고, 겹친 읽기는 하나다', { skip }, async (t) => {
  let now = 0
  const rest = createRest(() => now)
  const { docker, reader, logged } = await setup(t, { rest, timeouts: { listMs: 1000 } })
  docker.install()
  assert.equal((await reader.list()).state, 'ok')
  docker.put('hang')
  const first = reader.list()
  assert.equal(reader.list(), first)
  assert.deepEqual(await first, { state: 'failed', why: 'timeout' })
  assert.deepEqual(await reader.list(), { state: 'failed', why: 'resting' })
  assert.deepEqual(await reader.usage(), { state: 'failed', why: 'resting' })
  const sent = docker.calls().length
  now = 60_000
  docker.remove('hang')
  assert.equal((await reader.list()).state, 'ok')
  assert.ok(docker.calls().length > sent)
  assert.deepEqual(logged.map((entry) => entry.result), ['timeout'])
})

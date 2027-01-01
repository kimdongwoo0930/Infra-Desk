// 컨테이너 셸: pty 채널이 곧 컨테이너의 셸이다. sudo 비밀번호는 물음 뒤에 한 번, 시작 앞의 글은 밖으로 내지 않는다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ClientChannel } from 'ssh2'
import { aliveFunction, containerShellAsRoot, containerShellScript } from '../../src/main/commands/containers/common/exec'
import { createContainerShells } from '../../src/main/containers/shells'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { ID } from './samples'
import { tempDir } from '../helpers/temp'
import { setup, skip } from './setup'

const marks = { prompt: 'p', started: 's' }
const places = { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/var/run/docker.sock', owners: [0] }

test('번호가 16진수 64자가 아니면 글을 만들지 않고, sudo에게는 docker 한 줄만 준다', () => {
  for (const id of ['web', `${ID(1)};id`, ID(1).slice(1)]) {
    assert.throws(() => containerShellScript('/usr/bin/docker', 'unix:///var/run/docker.sock', places, id, 'm'))
    assert.throws(() => containerShellAsRoot('sudo', '/usr/bin/docker', places, id, marks))
  }
  const { script } = containerShellAsRoot('sudo', '/usr/bin/docker', places, ID(1), marks)
  const launch = script.split('\n').find((line) => line.includes(' -S -p '))!
  // 바깥 셸은 남아 있어야 한다(exec하지 않는다)
  assert.doesNotMatch(launch, /^exec /)
  assert.match(launch, /unset DOCKER_HOST/)
  assert.match(launch, /unix:\/\/\/var\/run\/docker\.sock/)
  assert.doesNotMatch(launch, /trusted|own\(\)/)
})

async function ready(t: TestContext, options: Parameters<typeof setup>[1], denied: boolean) {
  const s = await setup(t, options)
  s.docker.install()
  if (denied) s.docker.put('denied')
  const watch = { view: () => ({ containers: [{ id: ID(1), name: 'web' }] }), shell: () => s.reader.shell() } as unknown as ContainersWatch
  const shells = createContainerShells({ watch: () => watch, admin: s.admin })
  const open = () => shells.open(s.server, s.connection, ID(1), { cols: 80, rows: 24 }, () => true)
  return { ...s, shells, open }
}

/** 받은 글을 모은다 */
function listen(channel: ClientChannel) {
  let text = ''
  let code: number | undefined
  channel.on('data', (data: Buffer) => (text += data.toString()))
  channel.on('exit', (exit: number) => (code = exit))
  const closed = new Promise<void>((resolve) => channel.on('close', () => resolve()))
  channel.resume()
  const until = async (what: string): Promise<void> => {
    for (let i = 0; i < 500 && !text.includes(what); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(text.includes(what), JSON.stringify(text))
  }
  return { until, closed, text: () => text, code: () => code }
}

test('일반 권한: tty가 있는 docker exec이고, exit하면 채널이 끝난다', { skip }, async (t) => {
  const { open, docker, shells } = await ready(t, { mode: 'nopasswd' }, false)
  assert.equal(shells.name('a', ID(1)), 'web')
  const got = await open()
  assert.ok('channel' in got, 'problem' in got ? got.problem : 'refused')
  const heard = listen(got.channel)
  await heard.until('box tty')
  assert.doesNotMatch(heard.text(), /infradesk/)
  got.channel.write('hello\n')
  await heard.until('got hello')
  got.channel.write('exit\n')
  await heard.closed
  assert.equal(heard.code(), 3)
  const call = docker.calls().find((line) => line.includes(' exec '))!
  assert.match(call, new RegExp(`^user\\|.*exec -it --detach-keys=ctrl-@,ctrl-\\^,ctrl-_,ctrl-@ -e TERM=xterm-256color -e IDR_SHELL=[0-9a-f]{32} ${ID(1)} sh -c `))
  // exit으로 끝난 것은 더 하지 않는다
  assert.equal(docker.calls().filter((line) => line.includes(' exec ')).length, 1)
})

test('sudo: 기억한 비밀번호를 물음 뒤에 보내고, 비밀번호와 물음은 화면에 가지 않는다', { skip }, async (t) => {
  const { open, docker, sudo, reader, admin, server, logged } = await ready(t, { mode: 'password' }, true)
  assert.deepEqual(await open(), { problem: 'password' })
  assert.equal((await reader.unlock(Buffer.from(sudo.password), () => true)).state, 'ok')
  const before = sudo.received().length
  const got = await open()
  assert.ok('channel' in got, 'problem' in got ? got.problem : 'refused')
  const heard = listen(got.channel)
  await heard.until('box tty')
  assert.doesNotMatch(heard.text(), /sudo-pass|infradesk/)
  assert.equal(sudo.received().length, before + 1)
  got.channel.write('exit\n')
  await heard.closed
  assert.match(docker.calls().find((line) => line.includes(' exec '))!, /^1\|\/var\/empty\/infradesk-none\|/)
  assert.doesNotMatch(JSON.stringify(logged) + sudo.calls().join(), /sudo-pass/)
  // 그사이 서버에서 비밀번호를 바꿨다: 한 번만 보내고 잊는다
  writeFileSync(join(sudo.dir, 'password'), 'other\n')
  const sent = sudo.received().length
  assert.deepEqual(await open(), { problem: 'password' })
  assert.equal(sudo.received().length, sent + 1)
  assert.equal(admin.hasPassword(server), false)
})

test('NOPASSWD sudo는 묻지 않고 연다', { skip }, async (t) => {
  const { open, sudo } = await ready(t, { mode: 'nopasswd' }, true)
  const got = await open()
  assert.ok('channel' in got, 'problem' in got ? got.problem : 'refused')
  const heard = listen(got.channel)
  await heard.until('box tty')
  assert.equal(sudo.received().length, 0)
  got.channel.close()
})

for (const [name, denied] of [['일반 권한', false], ['sudo', true]] as const) {
  test(`${name}: 셸이 도는 채로 닫으면 컨테이너 안에 남은 셸을 끝낸다`, { skip }, async (t) => {
    const { open, docker } = await ready(t, { mode: 'nopasswd' }, denied)
    const got = await open()
    assert.ok('channel' in got)
    const heard = listen(got.channel)
    await heard.until('box tty')
    got.channel.close()
    const calls = () => docker.calls().filter((line) => line.includes(' exec '))
    for (let i = 0; i < 500 && calls().length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    const mark = /IDR_SHELL=([0-9a-f]{32})/.exec(calls()[0]!)![1]!
    assert.equal(calls().length, 2, calls().join('\n'))
    assert.match(calls()[1]!, new RegExp(`exec ${ID(1)} sh -c for p in /proc/.*IDR_SHELL=${mark}`))
  })
}

test('sudo가 HUP을 안으로 전하지 않아도(sudo-rs) 바깥 셸이 없어진 것을 보고 끝낸다', { skip }, async (t) => {
  const { open, docker, sudo } = await ready(t, { mode: 'nopasswd' }, true)
  // HUP을 무시하고, 터미널이 닫혀도 끝나지 않는 입력을 주는 sudo
  sudo.set('deaf')
  const got = await open()
  assert.ok('channel' in got, 'problem' in got ? got.problem : 'refused')
  const heard = listen(got.channel)
  await heard.until('box ')
  got.channel.close()
  const calls = () => docker.calls().filter((line) => line.includes(' exec '))
  for (let i = 0; i < 500 && calls().length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls().length, 2, calls().join('\n'))
  assert.match(calls()[1]!, new RegExp(`exec ${ID(1)} sh -c for p in /proc/`))
})

test('일반 권한: docker가 끊긴 것을 몰라도 터미널이 없어진 것을 보고 끝낸다', { skip }, async (t) => {
  const { open, docker } = await ready(t, { mode: 'nopasswd' }, false)
  docker.put('deaf')
  const got = await open()
  assert.ok('channel' in got)
  const heard = listen(got.channel)
  await heard.until('box deaf')
  got.channel.close()
  const calls = () => docker.calls().filter((line) => line.includes(' exec '))
  for (let i = 0; i < 500 && calls().length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls().length, 2, calls().join('\n'))
  assert.match(calls()[1]!, new RegExp(`exec ${ID(1)} sh -c for p in /proc/`))
})

test('비밀번호를 받은 지 오래되면 열려 있는 로그도 닫는다', { skip }, async (t) => {
  const { reader, sudo, docker } = await ready(t, { mode: 'password', admin: { maxMs: 1500 } }, true)
  docker.put('logs', '2027-01-01T10:00:00.000000001Z a\n')
  docker.put('logs-follow')
  assert.equal((await reader.unlock(Buffer.from(sudo.password), () => true)).state, 'ok')
  let closed = false
  const got = await reader.logs({ id: ID(1), tail: 10, follow: true }, { data: () => {}, closed: () => (closed = true) })
  assert.equal(got.state, 'ok')
  assert.equal(closed, false)
  for (let i = 0; i < 300 && !closed; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(closed)
})

test('지켜보기: 좀비, 터미널이 끊긴 것, 번호가 다시 쓰인 것은 없어진 것으로 본다', { skip }, async () => {
  // Linux의 /proc/번호/stat을 흉내 낸 것. 이름에 괄호와 빈칸이 있어도 된다
  const proc = tempDir()
  mkdirSync(join(proc, 'self'))
  mkdirSync(join(proc, '42'))
  const stat = (state: string, tty: number, born: number): string => `42 (a) sh) ${state} 1 42 42 ${tty} ${Array(14).fill(0).join(' ')} ${born} 0\n`
  const answers = (next: string | undefined): string => {
    writeFileSync(join(proc, '42', 'stat'), stat('S', 34816, 777))
    const change = next === undefined ? `rm ${join(proc, '42', 'stat')}` : `printf '%s' '${next.trim()}' > ${join(proc, '42', 'stat')}; echo >> ${join(proc, '42', 'stat')}`
    const script = ['set -f', 'o=42', ...aliveFunction(proc), 'alive && echo yes || echo no', change, 'alive && echo yes || echo no'].join('\n')
    return execFileSync('/bin/sh', ['-c', script]).toString().trim().replace('\n', ' ')
  }
  assert.equal(answers(stat('R', 34816, 777)), 'yes yes')
  assert.equal(answers(stat('Z', 34816, 777)), 'yes no')
  assert.equal(answers(stat('S', 0, 777)), 'yes no')
  assert.equal(answers(stat('S', 34816, 999)), 'yes no')
  assert.equal(answers(undefined), 'yes no')
})

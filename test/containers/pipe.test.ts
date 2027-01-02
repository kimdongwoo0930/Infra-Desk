// 관리자 권한으로 열어 두는 통로: sudo는 한 번, 낱말 둘만, 닫으면 남는 것이 없다. 가짜 sudo·docker·id를 쓴다
import assert from 'node:assert/strict'
import { chmodSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { containerPipeScript } from '../../src/main/commands/containers/common/session'
import { createRest } from '../../src/main/containers/rest'
import { createWordPipe } from '../../src/main/containers/pipe'
import { SudoError } from '../../src/main/ssh/admin/sudo'
import { until } from '../helpers/pool'
import { ID, line } from './samples'
import { alive, family, listed, setup, skip } from './setup'

/** 거절된 계정 하나와 돌고 있는 컨테이너 하나 */
async function refused(t: TestContext, options: Parameters<typeof setup>[1] = { mode: 'nopasswd' }) {
  const made = await setup(t, options)
  made.docker.install('system')
  made.docker.put('denied')
  listed(made.docker, line(1))
  made.docker.put('stats', `s ${ID(1)} 1.00% 1MiB / 1GiB\n`)
  return made
}

const asRoot = (calls: string[]): string[] => calls.filter((call) => call.startsWith('1|'))
const password = (sudo: { password: string }): Buffer => Buffer.from(sudo.password)

test('목록 세 번과 사용량 한 번에 sudo는 한 번. 적는 것도 한 줄', { skip }, async (t) => {
  const { docker, reader, logged, launched } = await refused(t)
  for (let i = 0; i < 3; i++) assert.equal((await reader.list()).state, 'ok')
  const used = await reader.usage()
  assert.ok(used.state === 'ok' && used.usage.length === 1, JSON.stringify(used))
  assert.equal(launched().length, 1)
  assert.equal(asRoot(docker.calls()).filter((call) => call.includes(' ps ')).length, 3)
  assert.deepEqual(logged.map((entry) => entry.label), ['관리자 권한 확인', '관리자 권한으로 컨테이너 읽는 통로 열기'])
  assert.equal(logged[1]!.requester, 'app')
})

test('같이 불러도 통로는 하나이고, 목록과 사용량의 답이 섞이지 않는다', { skip }, async (t) => {
  const { reader, admin, server, launched } = await refused(t)
  assert.equal((await reader.list()).state, 'ok')
  // 잠갔다 풀면 다시 연다
  admin.forgetAll()
  const [list, used] = await Promise.all([reader.list(), reader.usage()])
  assert.ok(list.state === 'ok' && list.containers.length === 1 && used.state === 'ok' && used.usage.length === 1, JSON.stringify([list, used, server.id]))
  assert.equal(launched().length, 2)
})

test('docker는 낱말을 받는 입력을 갖지 않는다', { skip }, async (t) => {
  const { docker, reader } = await refused(t)
  docker.put('peek')
  assert.equal((await reader.list()).state, 'ok')
  assert.equal((await reader.list()).state, 'ok')
  assert.ok(!docker.calls().includes('fd3|'), docker.calls().join('\n'))
})

async function rawPipe(t: TestContext, options: { maxBytes?: number; idleSec?: number } = {}) {
  const made = await refused(t)
  const pipe = await made.admin.pipe(made.server, made.connection, containerPipeScript(made.docker.places, { idleSec: options.idleSec }), (channel, rest) => ({ channel, words: createWordPipe(channel, rest, options.maxBytes) }))
  t.after(() => pipe.close())
  const greeting = await pipe.value.words.greeting(5000)
  assert.ok(greeting.ok)
  const shell = made.launched().at(-1)!
  return { ...made, pipe, shell }
}

const gone = (pids: number[], ms = 5000): Promise<void> => until(() => !pids.some(alive), `남은 프로세스 ${pids.join(' ')}`, ms)

test('모르는 줄이 오면 바로 끝나고 남는 것이 없다', { skip }, async (t) => {
  for (const word of ['ps', 'list; touch x', '']) {
    const { pipe, shell, docker } = await rawPipe(t)
    await until(() => family(shell).length > 1, '통로의 프로세스', 3000)
    const pids = family(shell)
    pipe.value.channel.write(`${word}\n`)
    await gone(pids)
    // 프로세스가 사라진 것보다 닫혔다는 소식이 늦게 올 수 있다
    await until(() => pipe.closed(), '닫힌 통로', 2000)
    assert.ok(!docker.calls().some((call) => call.includes(' ps ')), word)
  }
})

test('입력이 닫히면 재던 sleep까지 남지 않는다', { skip }, async (t) => {
  const { pipe, shell } = await rawPipe(t)
  assert.ok((await pipe.value.words.ask('list', 5000)).ok)
  await until(() => family(shell).length >= 3, '통로의 프로세스', 3000)
  const pids = family(shell)
  pipe.close()
  await gone(pids, 3000)
})

test('docker가 매달려 있어도 서버의 시간 제한 안에 끝난다', { skip }, async (t) => {
  const { docker, reader, launched } = await refused(t, { mode: 'nopasswd', limitSec: 2, timeouts: { listMs: 500 } })
  assert.equal((await reader.list()).state, 'ok')
  docker.put('stuck')
  const got = reader.list()
  await until(() => docker.stuck() !== undefined, '매달린 docker', 3000)
  const pids = [...family(launched()[0]!), docker.stuck()!]
  assert.deepEqual(await got, { state: 'failed', why: 'timeout' })
  await gone(pids, 8000)
})

test('서버의 시간 제한을 넘긴 docker는 늦었다고 답한다', { skip }, async (t) => {
  const { docker, reader } = await refused(t, { mode: 'nopasswd', limitSec: 1 })
  assert.equal((await reader.list()).state, 'ok')
  docker.put('stuck')
  assert.deepEqual(await reader.list(), { state: 'failed', why: 'timeout' })
})

test('낱말이 정한 시간 동안 없으면 스스로 끝난다', { skip }, async (t) => {
  const { pipe, shell } = await rawPipe(t, { idleSec: 2 })
  await until(() => family(shell).length > 1, '통로의 프로세스', 3000)
  const pids = family(shell)
  await gone(pids, 8000)
  await until(() => pipe.closed(), '닫힌 통로', 2000)
})

test('답이 상한을 넘으면 받지 않고 채널을 닫는다', { skip }, async (t) => {
  const { pipe, logged } = await rawPipe(t, { maxBytes: 300 })
  assert.deepEqual(await pipe.value.words.ask('list', 5000), { ok: false, why: 'too-big' })
  await until(() => pipe.closed(), '닫힌 통로')
  assert.deepEqual(await pipe.value.words.ask('stats', 5000), { ok: false, why: 'too-big' })
  assert.equal(logged.at(-1)!.label, '관리자 권한 통로 닫기')
})

test('늦은 답은 다음 답으로 읽지 않고 채널을 닫는다', { skip }, async (t) => {
  const { pipe, docker, shell } = await rawPipe(t)
  docker.put('hang')
  await until(() => family(shell).length > 1, '통로의 프로세스')
  assert.deepEqual(await pipe.value.words.ask('list', 300), { ok: false, why: 'timeout' })
  assert.deepEqual(await pipe.value.words.ask('stats', 5000), { ok: false, why: 'lost' })
  await until(() => pipe.closed(), '닫힌 통로')
  await gone(family(shell), 8000)
})

test('timeout이 없는 서버에서는 통로를 열지 않고 까닭을 알린다', { skip }, async (t) => {
  const { docker, reader, logged } = await refused(t, { mode: 'nopasswd', timeout: '/nonexistent/timeout' })
  assert.deepEqual(await reader.list(), { state: 'failed', why: 'no-timeout' })
  assert.ok(!docker.calls().some((call) => call.includes(' ps ')))
  assert.equal(logged.at(-1)!.command, '읽을 수 없음')
})

test('서버가 통로를 끊으면 한 번은 바로 다시 열고, 또 끊으면 뜸하게', { skip }, async (t) => {
  const { reader, launched } = await refused(t)
  const cut = async (): Promise<void> => {
    const pids = family(launched().at(-1)!)
    process.kill(pids[0]!, 'SIGKILL')
    await gone(pids.slice(0, 1))
    await sleep(100)
  }
  assert.equal((await reader.list()).state, 'ok')
  await cut()
  assert.equal((await reader.list()).state, 'ok')
  assert.equal(launched().length, 2)
  await cut()
  assert.deepEqual(await reader.list(), { state: 'failed', why: 'resting' })
  assert.equal(launched().length, 2)
})

test('연 뒤에 남이 바꿀 수 있게 된 docker는 다음 낱말에서 부르지 않는다', { skip }, async (t) => {
  const { docker, reader } = await refused(t)
  assert.equal((await reader.list()).state, 'ok')
  chmodSync(docker.at('system'), 0o775)
  const before = asRoot(docker.calls()).length
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'none' })
  assert.equal(asRoot(docker.calls()).length, before)
  chmodSync(docker.at('system'), 0o755)
  assert.equal((await reader.list()).state, 'ok')
})

test('비밀번호: 넣으면 열리고, 틀리면 기억하지 않는다', { skip }, async (t) => {
  const { sudo, reader, admin, server, launched } = await refused(t, { mode: 'password' })
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
  await assert.rejects(reader.unlock(Buffer.from('wrong'), () => true), (error: unknown) => error instanceof SudoError && error.kind === 'wrong')
  assert.equal(admin.hasPassword(server), false)
  assert.equal((await reader.unlock(password(sudo), () => true)).state, 'ok')
  assert.equal(admin.hasPassword(server), true)
  const count = launched().length
  assert.equal((await reader.list()).state, 'ok')
  assert.equal(launched().length, count)
  // 기억한 것이 있으면 다시 붙은 통로를 그것으로 연다
  reader.release()
  assert.equal((await reader.list()).state, 'ok')
  assert.equal(launched().length, count + 1)
})

test('창을 닫았으면 비밀번호를 보내지 않는다', { skip }, async (t) => {
  const { sudo, reader, admin, server } = await refused(t, { mode: 'password' })
  await assert.rejects(reader.unlock(password(sudo), () => false), (error: unknown) => error instanceof SudoError && error.kind === 'need-password')
  assert.deepEqual(sudo.received(), [])
  assert.equal(admin.hasPassword(server), false)
})

test('잠그면 바로 닫고 다시 묻는다. 서버가 바뀌어도 닫는다', { skip }, async (t) => {
  const { sudo, reader, admin, launched } = await refused(t, { mode: 'password' })
  assert.equal((await reader.unlock(password(sudo), () => true)).state, 'ok')
  const pids = family(launched().at(-1)!)
  admin.forgetAll()
  await gone(pids, 3000)
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
  assert.equal((await reader.unlock(password(sudo), () => true)).state, 'ok')
  const again = family(launched().at(-1)!)
  admin.serversChanged(() => undefined)
  await gone(again, 3000)
})

test('15분 쉬어 비밀번호를 잊어도 열린 통로는 남는다', { skip }, async (t) => {
  const { sudo, reader, admin, server, launched } = await refused(t, { mode: 'password', admin: { idleMs: 300 } })
  assert.equal((await reader.unlock(password(sudo), () => true)).state, 'ok')
  const count = launched().length
  await sleep(700)
  assert.equal(admin.hasPassword(server), false)
  assert.equal((await reader.list()).state, 'ok')
  assert.equal(launched().length, count)
  // 닫은 뒤에는 다시 묻는다
  reader.release()
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
})

test('비밀번호를 받은 때부터 정한 시간이 지나면 닫는다', { skip }, async (t) => {
  const { sudo, reader, launched } = await refused(t, { mode: 'password', admin: { maxMs: 1500 } })
  assert.equal((await reader.unlock(password(sudo), () => true)).state, 'ok')
  const pids = family(launched().at(-1)!)
  assert.equal((await reader.list()).state, 'ok')
  await gone(pids, 5000)
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
})

const MINUTE = 60_000

test('root로 알아본 것이 안 됐으면 쉬고, 되풀이되면 더 길게. 같은 결과는 한 번만 적는다', { skip }, async (t) => {
  let time = 0
  const { docker, reader, logged, launched } = await refused(t, { mode: 'nopasswd', now: () => time })
  docker.put('error', 'Cannot connect to the Docker daemon')
  // 일반 권한은 거절, root는 꺼짐
  for (let i = 0; i < 10; i++) assert.deepEqual(await reader.list(), { state: 'down' })
  assert.equal(launched().length, 1)
  const lines = logged.length
  time += 2 * MINUTE
  await reader.list()
  assert.equal(launched().length, 2)
  assert.equal(logged.length, lines)
  // 두 번째부터는 두 배
  time += 2 * MINUTE
  await reader.list()
  assert.equal(launched().length, 2)
  time += 2 * MINUTE
  await reader.list()
  assert.equal(launched().length, 3)
  assert.equal(logged.length, lines)

  // 다른 결과는 적는다
  chmodSync(docker.at('system'), 0o775)
  time += 60 * MINUTE
  assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'none' })
  assert.deepEqual([logged.length, logged.at(-1)!.command], [lines + 1, 'denied'])

  // 되면 연 것을 적고, 닫는 것도 적는다
  chmodSync(docker.at('system'), 0o755)
  docker.remove('error')
  time += 60 * MINUTE
  assert.equal((await reader.list()).state, 'ok')
  reader.release('시험')
  assert.deepEqual(logged.slice(lines + 1).map((entry) => entry.label), ['관리자 권한으로 컨테이너 읽는 통로 열기', '관리자 권한 통로 닫기'])
})

test('[다시 확인]은 쉬는 중에도 바로 해 본다', { skip }, async (t) => {
  const rest = createRest(() => 0)
  const { docker, reader, launched } = await refused(t, { mode: 'nopasswd', rest })
  docker.put('error', 'x')
  await reader.list()
  await reader.list()
  assert.equal(launched().length, 1)
  docker.remove('error')
  rest.retry()
  assert.equal((await reader.list()).state, 'ok')
  assert.equal(launched().length, 2)
})

test('비밀번호 없이 되던 sudo가 묻기 시작하면 한 번 뒤로는 띄우지 않는다', { skip }, async (t) => {
  const { sudo, reader, admin, server, launched } = await refused(t)
  assert.equal((await reader.list()).state, 'ok')
  reader.release()
  sudo.set('password')
  for (let i = 0; i < 5; i++) assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
  assert.equal(launched().length, 2)
  assert.deepEqual(sudo.received(), [])
  assert.equal(admin.known(server)?.sudo, 'password')
})

test('sudo가 여는 동안 닫으면 root에게 글을 보내지 않는다', { skip }, async (t) => {
  const { docker, reader, launched } = await refused(t, { mode: 'nopasswd', sudoDelay: 0.5 })
  const got = reader.list()
  await until(() => launched().length === 1, 'sudo', 5000)
  reader.close()
  assert.equal((await got).state, 'failed')
  await sleep(1500)
  assert.deepEqual(asRoot(docker.calls()), [])
})

/** 가짜 sudo의 글을 바꾼다: 알아보는 것(-n)은 되고, 띄우는 것은 body */
const brokenSudo = (path: string, body: string, probe = 'exit 0'): void =>
  writeFileSync(path, `#!/bin/sh\ndir=\${0%/*}\np=; n=\nwhile [ $# -gt 0 ]; do case $1 in -n) n=1 ;; -p) p=$2; shift ;; --) shift; break ;; -*) ;; *) break ;; esac; shift; done\n[ -n "$n" ] && { ${probe}; }\n${body}\n`, { mode: 0o755 })

const failures: [string, string, object][] = [
  ['띄우는 것만 거절(종료 코드 1)', 'exit 1', { state: 'denied', sudo: 'password' }],
  ['신호로 죽음', 'kill -9 $$', { state: 'failed', why: 'failed' }],
  ['답이 없음', 'exec sleep 2', { state: 'failed', why: 'failed' }]
]
for (const [name, body, expected] of failures) {
  test(`통로를 띄우지 못해도 쉰다: ${name}`, { skip }, async (t) => {
    let time = 0
    const { sudo, reader, logged, launched } = await refused(t, { mode: 'nopasswd', now: () => time, admin: { waitMs: 800 } })
    brokenSudo(sudo.path, body)
    for (let i = 0; i < 5; i++) assert.deepEqual(await reader.list(), expected)
    assert.equal(launched().length, 1)
    const lines = logged.length
    time += 2 * MINUTE
    await reader.list()
    assert.deepEqual([launched().length, logged.length], [2, lines])
  })
}

test('조용히 연 것이 다르게 안 되면 한 줄 적는다', { skip }, async (t) => {
  let time = 0
  const { sudo, reader, logged } = await refused(t, { mode: 'nopasswd', now: () => time })
  brokenSudo(sudo.path, 'exit 1')
  await reader.list()
  const lines = logged.length
  brokenSudo(sudo.path, 'kill -9 $$')
  time += 2 * MINUTE
  await reader.list()
  // 띄운 것의 줄은 조용해서 없고, 결과의 한 줄만
  assert.deepEqual(logged.slice(lines).map((entry) => [entry.command, entry.result]), [['failed', 'refused']])
})

test('기억한 비밀번호를 보낸 뒤에 안 되면 저절로 다시 보내지 않는다. 기억은 남고, 누르면 한 번 더', { skip }, async (t) => {
  let time = 0
  const rest = createRest(() => time)
  const { sudo, reader, admin, server, connection } = await refused(t, { mode: 'password', rest })
  await admin.unlock(server, connection, password(sudo))
  const before = sudo.received().length
  brokenSudo(sudo.path, `printf '%s' "$p" >&2; IFS= read -r got || exit 1; printf '%s\\n' "$got" >> "$dir/received"; kill -9 $$`, `exit 1`)
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await reader.list(), { state: 'denied', sudo: 'password' })
    time += 60 * MINUTE
  }
  assert.equal(sudo.received().length, before + 1)
  assert.ok(admin.hasPassword(server))
  rest.retry()
  await reader.list()
  assert.equal(sudo.received().length, before + 2)
})

test('연결이 끊겨서 못 띄운 것은 쉬지 않는다', { skip }, async (t) => {
  const rest = createRest(() => 0)
  const { reader, connection, launched } = await refused(t, { mode: 'nopasswd', sudoDelay: 0.5, rest })
  const got = reader.list()
  await until(() => launched().length === 1, 'sudo', 5000)
  connection.close()
  assert.deepEqual(await got, { state: 'failed', why: 'lost' })
  assert.equal(rest.rootBlocked(), undefined)
})

test('sudo가 root가 아니면 실패로', { skip }, async (t) => {
  const { docker, reader } = await refused(t, { mode: 'nopasswd', plain: true })
  assert.deepEqual(await reader.list(), { state: 'failed', why: 'lost' })
  assert.ok(!docker.calls().some((call) => call.includes(' ps ')))
})

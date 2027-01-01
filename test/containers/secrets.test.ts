// 잠긴 환경변수를 확인 뒤에 보기. 연습용 sshd와 가짜 docker·sudo로 본다: 통과 여부와 값은 main(envViews)만 갖는다
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { createEnvViews } from '../../src/main/containers/envViews'
import { setTimeout as sleep } from 'node:timers/promises'
import type { SudoMode } from '../helpers/fake-sudo'
import { ID } from './samples'
import { setup, skip } from './setup'

const ENV = ['PATH=/usr/bin', 'API_TOKEN=SECRETVALUE-1', 'DB=postgres://u:SECRETVALUE-2@db/x']

async function viewing(t: TestContext, { mode = 'password' as SudoMode } = {}) {
  const s = await setup(t, { mode, recording: true })
  s.docker.install()
  s.docker.put('image-id', `sha256:${'a'.repeat(64)}\n`)
  s.docker.put('env', `e ${JSON.stringify(ENV)}\n`)
  s.docker.put('image-env', `i ${JSON.stringify([])}\n`)
  const noted: [string, boolean][] = []
  const time = { ahead: 0 }
  const views = createEnvViews({
    read: async (_server, id, wanted, quiet) => {
      const got = await s.reader.env(id, wanted, quiet)
      return got.state === 'ok' ? { ...got, compose: false } : got
    },
    proof: () => ({ name: 'redis', kind: () => s.reader.proofKind(), prove: (password, wanted) => s.reader.prove(password, wanted) }),
    mask: () => false,
    note: (_server, name, passed) => void noted.push([name, passed]),
    now: () => Date.now() + time.ahead
  })
  const opened = await views.open(1, 'a', ID(1))
  assert.ok(opened.state === 'ok', JSON.stringify(opened))
  const at = (name: string): number => opened.rows.find((row) => row.name === name)!.at
  const value = (): string | undefined => views.reveal(1, 'a', ID(1), at('API_TOKEN'))
  const unlock = (password?: string) => views.unlock(1, 'a', ID(1), password === undefined ? undefined : Buffer.from(password))
  const ask = () => views.ask(1, 'a', ID(1))
  return { ...s, views, opened, noted, time, value, unlock, ask }
}

test('통과하기 전에는 값이 없고, 틀린 비밀번호와 비밀번호 없는 요청은 통과가 아니다', { skip }, async (t) => {
  const s = await viewing(t)
  assert.equal(s.value(), undefined)
  assert.equal(await s.ask(), 'password')
  assert.equal((await s.unlock()).state, 'failed')
  assert.equal((await s.unlock('wrong')).state, 'failed')
  assert.equal(s.value(), undefined)
  const got = await s.unlock(s.sudo.password)
  assert.ok(got.state === 'ok', JSON.stringify(got))
  assert.deepEqual(got.rows.filter((row) => row.locked).map((row) => row.revealable), [true, true])
  assert.equal(s.value(), 'SECRETVALUE-1')
  assert.deepEqual(s.noted, [['redis', false], ['redis', false], ['redis', true]])
  assert.doesNotMatch(JSON.stringify([s.opened, got, s.logged, s.noted]), /SECRETVALUE|sudo-pass/)
  // 변수의 이름은 기록에 없다
  assert.doesNotMatch(JSON.stringify(s.logged), /API_TOKEN/)
  // 확인은 기억하지 않는다
  assert.equal(s.admin.remembered('a'), false)
  // -k: 서버에 남은 sudo의 기억도 쓰지 않는다
  assert.ok(s.sudo.calls().filter((call) => call.includes(' -S ')).every((call) => call.startsWith('-k ')))
})

test('기억한 비밀번호가 있어도 새로 묻고, 그 기억은 그대로 둔다', { skip }, async (t) => {
  const r = await setup(t, { mode: 'password', recording: true })
  r.docker.install()
  r.docker.put('denied')
  r.docker.put('env', `e ${JSON.stringify(ENV)}\n`)
  assert.equal((await r.reader.unlock(Buffer.from(r.sudo.password), () => true)).state, 'ok')
  assert.ok(r.admin.remembered('a'))
  assert.equal(await r.reader.proofKind(), 'password')
  const before = r.sudo.received().length
  await assert.rejects(r.reader.prove(Buffer.from('wrong'), () => true))
  assert.equal(r.sudo.received().length, before + 1)
  assert.equal(await r.reader.prove(Buffer.from(r.sudo.password), () => true), 'ok')
  assert.equal(r.sudo.received().length, before + 2)
  assert.ok(r.admin.remembered('a'))
})

test('5분, 탭을 떠남, 잠금에 값이 없어진다', { skip }, async (t) => {
  const s = await viewing(t)
  assert.equal((await s.unlock(s.sudo.password)).state, 'ok')
  s.time.ahead = 5 * 60_000
  assert.equal(s.value(), undefined)
  s.time.ahead = 0
  assert.equal((await s.unlock(s.sudo.password)).state, 'ok')
  s.views.clear()
  assert.equal(s.value(), undefined)
  // 닫힌 뒤에는 확인도 하지 않는다
  const received = s.sudo.received().length
  assert.equal((await s.unlock(s.sudo.password)).state, 'failed')
  assert.equal(await s.ask(), 'failed')
  assert.equal(s.sudo.received().length, received)
})

test('비밀번호 창을 닫으면 맞아도 열지 않는다', { skip }, async (t) => {
  const s = await viewing(t)
  const pending = s.unlock(s.sudo.password)
  await sleep(0)
  s.views.cancel(1)
  assert.equal((await pending).state, 'failed')
  assert.equal(s.value(), undefined)
})

test('물을 비밀번호가 없으면 확인 창으로: 비밀번호 없는 sudo', { skip }, async (t) => {
  const s = await viewing(t, { mode: 'nopasswd' })
  assert.equal(await s.ask(), 'confirm')
  assert.deepEqual(await s.unlock('anything'), { state: 'confirm' })
  assert.equal(s.value(), undefined)
  assert.equal((await s.unlock()).state, 'ok')
  assert.equal(s.value(), 'SECRETVALUE-1')
})

test('sudo를 쓸 수 없는 계정은 비밀번호가 맞으면 통과한다', { skip }, async (t) => {
  const s = await viewing(t, { mode: 'not-sudoer' })
  assert.equal((await s.unlock('wrong')).state, 'failed')
  assert.equal((await s.unlock(s.sudo.password)).state, 'ok')
})

// 물은 뒤 틀리면 두 번째 물음까지 가는 가짜 sudo. 물음 앞(before), 틀렸을 때(wrong), 맞았을 때(right)의 글을 바꾼다
const sudoSaying = (path: string, before: string, wrong: string, right: string): void =>
  writeFileSync(path, `#!/bin/sh
n=; p=
while [ $# -gt 0 ]; do case $1 in -n) n=1; shift ;; -p) p=$2; shift 2 ;; --) shift; break ;; -*) shift ;; *) break ;; esac; done
[ -n "$n" ] && { echo 'sudo: a password is required' >&2; exit 1; }
${before}
printf '%s' "$p" >&2; IFS= read -r given
if [ "$given" = sudo-pass ]; then ${right}; exit 1; fi
${wrong}
`, { mode: 0o755 })
const AGAIN = `echo 'Sorry, try again.' >&2; printf '%s' "$p" >&2; IFS= read -r given; exit 1`
const said = (line: string): string => `echo "${line}" >&2`
const RUN = 'exec "$@"'

for (const [name, before, wrong, right] of [
  ['sudo의 권한 없는 계정', ':', AGAIN, said('practice is not in the sudoers file.')],
  ['sudo-rs의 권한 없는 계정', ':', AGAIN, said("sudo: I'm sorry practice. I'm afraid I can't do that")],
  ['물음 앞의 안내에 그 말이 있음', said('Anyone who is not allowed to run commands here must leave.'), AGAIN, RUN],
  ['틀렸다는 글에 그 말이 있음', ':', `${said("I'm afraid I can't do that")}; ${AGAIN}`, RUN],
  ['한 번만 묻고 틀렸다는 글에 그 말이 있음', ':', `${said("I'm afraid I can't do that")}; ${said('sudo: 1 incorrect password attempt')}; exit 1`, RUN]
] as const) {
  test(`${name}: 틀린 비밀번호는 통과가 아니고 맞는 비밀번호는 통과다`, { skip }, async (t) => {
    const s = await viewing(t)
    sudoSaying(s.sudo.path, before, wrong, right)
    assert.equal(await s.ask(), 'password')
    assert.equal((await s.unlock('wrong-pass')).state, 'failed')
    assert.equal(s.value(), undefined)
    assert.equal((await s.unlock(s.sudo.password)).state, 'ok')
    assert.equal(s.value(), 'SECRETVALUE-1')
  })
}

test('묻지 않고 권한이 없다는 sudo(sudo-rs)는 확인 창이다. 컨테이너 읽기의 판단은 그대로다', { skip }, async (t) => {
  const s = await viewing(t, { mode: 'refuses' })
  assert.equal(await s.ask(), 'confirm')
  assert.equal((await s.unlock()).state, 'ok')
  assert.equal(s.value(), 'SECRETVALUE-1')
  assert.deepEqual(s.sudo.received(), [])
  // 미리 알아보지 못했어도 비밀번호 창에서 확인 창으로 간다
  assert.equal(await s.reader.prove(Buffer.from('whatever'), () => true), 'noask')
  assert.deepEqual(s.sudo.received(), [])
  const fresh = await setup(t, { mode: 'refuses' })
  fresh.docker.install()
  fresh.docker.put('denied')
  assert.deepEqual(await fresh.reader.list(), { state: 'denied', sudo: 'password' })
})

test('묻지 않고 다른 까닭으로 끝난 sudo는 확인 창이 아니고 통과도 아니다', { skip }, async (t) => {
  // warns: 권한이 없다는 말이 있어도 비밀번호를 묻겠다는 말이 같이 있다
  for (const mode of ['broken', 'requiretty', 'warns'] as const) {
    const s = await viewing(t, { mode })
    assert.equal(await s.ask(), 'password', mode)
    assert.equal((await s.unlock('sudo-pass')).state, 'failed', mode)
    assert.equal(s.value(), undefined)
  }
})

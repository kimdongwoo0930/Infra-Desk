// 로그인: 비밀번호, keyboard-interactive, 키 파일, 묻기. 모두 127.0.0.1의 연습용 서버
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { LOGGED_IN } from '../../../src/main/ssh/check/reasons'
import { fingerprintOf } from '../../../src/main/ssh/trust/hostKey'
import { handles } from '../../helpers/net'
import { ASKING, authStep, begin, DENIED, LOGGED, loginServer, PASSPHRASE, PASSWORD, secrets, states } from '../../helpers/ssh-auth'
import { makeKey, type KeyFile } from '../../helpers/ssh-practice'
import { tempDir } from '../../helpers/temp'

const HOST = makeKey()
const USERKEY = makeKey()
const RSA = makeKey('rsa', 3072)
const ECDSA = makeKey('ecdsa', 256)
const OTHER = makeKey()
const password = { kind: 'password', saved: false } as const

function locked(key: KeyFile): string {
  const path = join(tempDir(), 'locked')
  copyFileSync(key.path, path)
  chmodSync(path, 0o600)
  execFileSync('ssh-keygen', ['-q', '-p', '-P', '', '-N', PASSPHRASE, '-f', path])
  return path
}

async function quiet(t: TestContext, server: { sockets: Set<unknown> }): Promise<void> {
  await sleep(60)
  assert.equal(server.sockets.size, 0, t.name)
}

test('비밀번호: 먼저 none, 서버가 받으면 한 번 보낸다', async (t) => {
  const server = await loginServer(t, HOST, { password: PASSWORD })
  const vault = secrets({ password: PASSWORD })
  const check = await begin(server.port, HOST, password, { secrets: vault.source }).done
  assert.deepEqual([states(check), authStep(check).detail], [LOGGED, LOGGED_IN.plain])
  assert.deepEqual(server.methods(), ['none', 'password'])
  assert.deepEqual(vault.accepted, [], '물어서 받은 값이 아니면 저장 자리에 넘기지 않는다')
  await quiet(t, server)
})

test('틀린 비밀번호는 다시 보내지 않는다', async (t) => {
  const server = await loginServer(t, HOST, { password: 'right', methods: ['password', 'keyboard-interactive'] })
  const vault = secrets({ password: PASSWORD })
  const check = await begin(server.port, HOST, password, { secrets: vault.source }).done
  assert.deepEqual([states(check), authStep(check).detail], [DENIED, '비밀번호나 사용자 이름이 맞지 않아요'])
  assert.deepEqual(server.methods(), ['none', 'password'])
  await quiet(t, server)
})

test('비밀번호를 안 받는 서버에는 보내지도 묻지도 않는다', async (t) => {
  const server = await loginServer(t, HOST, { methods: ['publickey'] })
  const vault = secrets({})
  const check = await begin(server.port, HOST, password, { secrets: vault.source }).done
  assert.equal(states(check), DENIED)
  assert.equal(authStep(check).detail, '이 서버는 비밀번호 로그인을 받지 않아요')
  assert.deepEqual(authStep(check).hints, ['이 서버는 키 파일이나 ssh-agent로 로그인할 수 있어요'])
  assert.deepEqual([server.methods(), vault.asked], [['none'], []])
  await quiet(t, server)
})

test('키를 안 받는 서버: 키 파일을 읽지도 않는다', async (t) => {
  const server = await loginServer(t, HOST, { methods: ['password'] })
  const check = await begin(server.port, HOST, { kind: 'key-path', path: '/nonexistent/key' }).done
  assert.equal(authStep(check).detail, '이 서버는 키 로그인을 받지 않아요')
  assert.deepEqual(server.methods(), ['none'])
})

const hidden = { prompt: 'Password:', echo: false }

test('keyboard-interactive: 숨기는 칸 하나만 답한다', async (t) => {
  const server = await loginServer(t, HOST, { methods: ['keyboard-interactive'], prompts: [[hidden]] })
  const check = await begin(server.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source }).done
  assert.equal(states(check), LOGGED)
  assert.deepEqual(server.attempts.at(-1), { method: 'answer', password: PASSWORD })
  await quiet(t, server)
})

test('묻는 것이 둘이거나, 보이는 칸이거나, 두 번째 물음에는 답하지 않는다', async (t) => {
  const cases: [string, { prompt: string; echo: boolean }[][], number][] = [
    ['둘', [[hidden, hidden]], 0],
    ['보이는 칸', [[{ prompt: 'Code:', echo: true }]], 0],
    ['두 번째', [[hidden], [{ prompt: 'Verification code:', echo: false }]], 1]
  ]
  for (const [name, prompts, answers] of cases) {
    const server = await loginServer(t, HOST, { methods: ['keyboard-interactive'], prompts })
    const check = await begin(server.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source }).done
    assert.equal(authStep(check).detail, '서버가 비밀번호 말고 다른 것도 물어봐요. 2단계 인증은 아직 지원하지 않아요', name)
    assert.equal(server.attempts.filter((a) => a.method === 'answer').length, answers, name)
    await quiet(t, server)
  }
})

test('추가 인증(partialSuccess)과 비밀번호 바꾸기는 지원하지 않는다고 알린다', async (t) => {
  const partial = await loginServer(t, HOST, { password: PASSWORD, partial: true, methods: ['password', 'publickey'] })
  const first = await begin(partial.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source }).done
  assert.equal(authStep(first).detail, '이 서버는 로그인을 두 번 확인해요. 추가 인증은 아직 지원하지 않아요')
  assert.deepEqual(partial.methods(), ['none', 'password'])
  const change = await loginServer(t, HOST, { changePassword: true })
  const second = await begin(change.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source }).done
  assert.equal(authStep(second).detail, '서버가 비밀번호를 바꾸라고 해요. 앱에서 바꾸는 것은 아직 지원하지 않아요')
  assert.deepEqual(change.methods(), ['none', 'password'])
  await quiet(t, partial)
  await quiet(t, change)
})

test('고른 방식과 달라도 서버가 none을 받아주면 로그인이고, 아무것도 꺼내지 않는다', async (t) => {
  const server = await loginServer(t, HOST, { none: true })
  const vault = secrets({})
  const check = await begin(server.port, HOST, password, { secrets: vault.source }).done
  assert.deepEqual([states(check), authStep(check).detail], [LOGGED, LOGGED_IN.nothing])
  assert.deepEqual([server.methods(), vault.asked], [['none'], []])
})

test('키 파일: ED25519, RSA(SHA-2), ECDSA, 암호가 걸린 키', async (t) => {
  for (const key of [USERKEY, RSA, ECDSA]) {
    const server = await loginServer(t, HOST, { publicKeys: [key] })
    const check = await begin(server.port, HOST, { kind: 'key-path', path: key.path }).done
    assert.deepEqual([states(check), authStep(check).detail], [LOGGED, LOGGED_IN.plain])
    assert.deepEqual(server.methods(), ['none', 'publickey', 'publickey'])
    await quiet(t, server)
  }
  const server = await loginServer(t, HOST, { publicKeys: [USERKEY] })
  const vault = secrets({ passphrase: PASSPHRASE })
  const check = await begin(server.port, HOST, { kind: 'key-path', path: locked(USERKEY) }, { secrets: vault.source }).done
  assert.deepEqual([states(check), vault.asked, vault.accepted], [LOGGED, ['passphrase'], []])
})

test('서버에 없는 키와 키 파일의 실패', async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [USERKEY] })
  const dir = tempDir()
  const big = join(dir, 'big')
  writeFileSync(big, 'x'.repeat(200 * 1024))
  const junk = join(dir, 'junk')
  writeFileSync(junk, 'not a key')
  const unreadable = join(dir, 'unreadable')
  copyFileSync(USERKEY.path, unreadable)
  chmodSync(unreadable, 0)
  const cases: [string, string, string | undefined][] = [
    [OTHER.path, '서버가 이 키를 받아주지 않았어요', undefined],
    [join(dir, 'none'), `키 파일이 없어요 · ${join(dir, 'none')}`, 'key-missing'],
    [dir, `파일이 아니에요 · ${dir}`, undefined],
    [big, `키 파일이라기에는 너무 커요 · ${big}`, undefined],
    [junk, `SSH 개인 키 파일이 아니에요 · ${junk}`, undefined],
    [`${USERKEY.path}.pub`, `공개 키(.pub)예요. 짝이 되는 개인 키 파일을 골라주세요 · ${USERKEY.path}.pub`, undefined],
    ...(process.platform === 'win32' ? [] : ([[unreadable, `키 파일을 읽을 권한이 없어요 · ${unreadable}`, undefined]] as [string, string, undefined][]))
  ]
  for (const [path, detail, reason] of cases) {
    const check = await begin(server.port, HOST, { kind: 'key-path', path }).done
    assert.deepEqual([states(check), authStep(check).detail, authStep(check).reason], [DENIED, detail, reason], path)
  }
  chmodSync(unreadable, 0o600)
  await quiet(t, server)
})

test('~ 경로는 그 홈에서 풀고, 키 목록의 지문이 달라졌으면 알린다', async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [USERKEY] })
  const key = (id: string) => (id === 'k' ? { path: USERKEY.path, fingerprint: fingerprintOf(OTHER.blob) } : id === 'same' ? { path: USERKEY.path, fingerprint: fingerprintOf(USERKEY.blob) } : undefined)
  const changed = await begin(server.port, HOST, { kind: 'key', keyId: 'k' }, { key }).done
  assert.deepEqual([states(changed), authStep(changed).detail], [LOGGED, `${LOGGED_IN.plain} · 키 파일이 추가할 때와 달라졌어요`])
  const same = await begin(server.port, HOST, { kind: 'key', keyId: 'same' }, { key }).done
  assert.equal(authStep(same).detail, LOGGED_IN.plain)
  const gone = await begin(server.port, HOST, { kind: 'key', keyId: 'gone' }, { key }).done
  assert.equal(authStep(gone).detail, '키 목록에 없는 키예요')
  const tilde = await begin(server.port, HOST, { kind: 'key-path', path: '~/.ssh/id' }).done
  assert.equal(authStep(tilde).reason, 'key-missing')
})

test('비밀번호 묻기: 묻는 동안 연결과 타이머가 없고, 답하면 다시 연결해 로그인한다', async (t) => {
  const server = await loginServer(t, HOST, { password: PASSWORD })
  const vault = secrets({})
  const run = begin(server.port, HOST, password, { secrets: vault.source })
  const asking = await run.done
  assert.deepEqual([asking.result, states(asking), authStep(asking).secret, authStep(asking).detail], ['needs-secret', ASKING, 'password', '비밀번호를 넣어 주세요'])
  await quiet(t, server)
  assert.equal(handles(), 0)
  assert.equal(run.trust(), undefined, '지문을 묻는 중이 아니다')
  const before = run.seen.length
  const done = run.answer(PASSWORD, true)!
  assert.equal(run.answer(PASSWORD), undefined, '두 번째 답')
  const check = await done
  assert.deepEqual([check.result, states(check), check.hostKeySource], ['ok', LOGGED, 'known_hosts'])
  for (const snapshot of run.seen.slice(before)) assert.match(states(snapshot), /^ok ok ok /)
  assert.deepEqual(vault.accepted, [{ secret: 'password', value: PASSWORD, remember: true }])
  assert.deepEqual(server.methods(), ['none', 'none', 'password'])
  assert.equal(run.answer(PASSWORD), undefined, '끝난 확인')
  await quiet(t, server)
})

test('묻는 동안 취소하면 아무것도 나가지 않는다', async (t) => {
  const server = await loginServer(t, HOST, { password: PASSWORD })
  const run = begin(server.port, HOST, password)
  await run.done
  run.cancel()
  assert.equal(states(run.seen.at(-1)!), 'ok ok ok skipped skipped')
  assert.equal(run.seen.at(-1)!.hostKey, undefined)
  assert.equal(run.answer(PASSWORD), undefined)
  await quiet(t, server)
  assert.deepEqual(server.methods(), ['none'])
})

test('묻는 사이에 서버의 지문이 바뀌면 로그인 정보가 나가지 않는다', async (t) => {
  const first = await loginServer(t, HOST, { password: PASSWORD })
  const run = begin(first.port, HOST, password)
  await run.done
  await first.stop()
  const second = await loginServer(t, OTHER, { password: PASSWORD }, first.port)
  const check = await run.answer(PASSWORD)!
  assert.deepEqual([check.result, states(check), check.hostKey, check.hostKeySource], ['failed', DENIED, undefined, undefined])
  assert.equal(authStep(check).detail, '신뢰하는 사이에 서버의 지문이 달라져서 연결을 막았어요')
  assert.equal(authStep(check).changedKey?.received.fingerprint, OTHER.fingerprint)
  await quiet(t, second)
  assert.deepEqual([second.attempts, [...second.users]], [[], []])
})

test('키 암호 묻기: 틀리면 연결하지 않고 다시 묻는다', async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [USERKEY] })
  const vault = secrets({})
  const run = begin(server.port, HOST, { kind: 'key-path', path: locked(USERKEY) }, { secrets: vault.source })
  const asking = await run.done
  assert.deepEqual([states(asking), authStep(asking).secret, authStep(asking).detail], [ASKING, 'passphrase', '키 암호를 넣어 주세요'])
  await quiet(t, server)
  const attempts = server.attempts.length
  for (const wrong of ['nope', '']) {
    const again = await run.answer(wrong)!
    assert.deepEqual([states(again), authStep(again).detail, authStep(again).secret], [ASKING, '키 암호가 맞지 않아요', 'passphrase'])
  }
  assert.equal(server.attempts.length, attempts)
  const check = await run.answer(PASSPHRASE)!
  assert.equal(states(check), LOGGED)
  assert.deepEqual(vault.accepted, [{ secret: 'passphrase', value: PASSPHRASE, remember: false }])
  await quiet(t, server)
})

test('저장한 키 암호가 틀리면 다시 묻는다', async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [USERKEY] })
  const run = begin(server.port, HOST, { kind: 'key-path', path: locked(USERKEY) }, { secrets: secrets({ passphrase: 'stale' }).source })
  const asking = await run.done
  assert.equal(authStep(asking).detail, '저장한 키 암호가 맞지 않아요. 다시 넣어 주세요')
  run.cancel()
})

test('키 암호를 확인하는 중에 취소', async (t) => {
  const server = await loginServer(t, HOST, { publicKeys: [USERKEY] })
  const run = begin(server.port, HOST, { kind: 'key-path', path: locked(USERKEY) })
  await run.done
  const done = run.answer(PASSPHRASE)!
  run.cancel()
  assert.equal((await done).result, 'cancelled')
  await quiet(t, server)
})

test('비밀값은 확인 객체, console, 던진 오류 어디에도 없다', async (t) => {
  const printed: unknown[] = []
  for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) t.mock.method(console, name, (...args: unknown[]) => printed.push(args))
  const everything: unknown[] = []
  const throwing = {
    password: async (): Promise<string> => {
      throw new Error(PASSWORD)
    },
    passphrase: async () => PASSPHRASE,
    accepted: () => {
      throw new Error(PASSWORD)
    }
  }
  const good = await loginServer(t, HOST, { password: PASSWORD, publicKeys: [USERKEY] })
  const bad = await loginServer(t, HOST, { password: 'right' })
  const path = locked(USERKEY)
  const runs = [
    begin(good.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source }),
    begin(bad.port, HOST, password, { secrets: secrets({ password: PASSWORD }).source }),
    begin(good.port, HOST, password, { secrets: throwing }),
    begin(good.port, HOST, { kind: 'key-path', path }, { secrets: throwing }),
    begin(good.port, HOST, { kind: 'key-path', path }, { secrets: secrets({ passphrase: `${PASSPHRASE}-wrong` }).source })
  ]
  for (const run of runs) everything.push(await run.done, run.seen)
  const asked = begin(good.port, HOST, password, { secrets: { ...throwing, password: async () => undefined } })
  await asked.done
  everything.push(await asked.answer(PASSWORD, true), asked.seen)
  runs.at(-1)!.cancel()
  const text = JSON.stringify([everything, printed])
  assert.doesNotMatch(text, /SECRET|BEGIN OPENSSH|right/)
  assert.match(text, /확인하다가 문제가 생겼어요/)
})

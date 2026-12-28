// 진행기를 처음부터 끝까지: 묻기, 신뢰, 다시 연결, 막기. 모두 127.0.0.1과 임시 홈
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { describeHostKey } from '../../../src/main/ssh/trust/hostKey'
import { startCheck, type CheckOptions } from '../../../src/main/ssh/check/runner'
import type { ConnectionCheck } from '../../../src/shared/models/check'
import type { ServerDraft } from '../../../src/shared/models/server'
import { fakeSsh, MSG } from '../../helpers/fakeSsh'
import { closedPort, handles, practice } from '../../helpers/net'
import { until } from '../../helpers/pool'
import { beforeLogin, makeHome, makeKey, sshServer, type KeyFile } from '../../helpers/ssh-practice'

const KEY = makeKey('ed25519')
const OTHER = makeKey('ed25519')
const RSA = makeKey('rsa', 2048)

const draft: ServerDraft = {
  name: 'practice',
  groupId: 'g',
  host: '127.0.0.1',
  port: 22,
  user: 'secret-user',
  auth: { kind: 'password', saved: false },
  source: 'manual',
  password: 'hunter2-평문'
}
const known = (port: number, key: KeyFile, marker = ''): string => `${marker}[127.0.0.1]:${port} ${key.line}\n`
const stored = (key: KeyFile) => ({ type: describeHostKey(key.blob)!.type, fingerprint: key.fingerprint, trustedAt: 1 })

function begin(port: number, extra: Partial<CheckOptions> & { home?: string } = {}) {
  const seen: ConnectionCheck[] = []
  const running = startCheck({
    draft: { ...draft, port },
    steps: beforeLogin(() => extra.home ?? makeHome()),
    timeoutSec: 5,
    onChange: (c) => seen.push(c),
    ...extra
  })
  return { ...running, seen }
}
const states = (check: ConnectionCheck): string => check.steps.map((s) => s.state).join(' ')
const hostStep = (check: ConnectionCheck) => check.steps[2]!
const PASSED = 'ok ok ok skipped skipped'
const BLOCKED = 'ok ok failed skipped skipped'
const ASKING = 'ok ok needs-trust waiting waiting'

async function quiet(t: TestContext, ...servers: { sockets: Set<unknown> }[]): Promise<void> {
  // 뒤늦게 새로 붙는 것이 있는지 잠깐 두고 본 뒤, 서버가 닫힘을 볼 때까지 기다린다
  await sleep(60)
  await until(() => servers.every((server) => server.sockets.size === 0), `${t.name}: 서버에 남은 연결`)
}

test('처음 보는 서버: 묻기 → 신뢰 → 다시 연결해서 통과. 1·2단계는 다시 깜빡이지 않는다', async (t) => {
  const server = await sshServer(t, [KEY])
  const run = begin(server.port)
  const asking = await run.done
  assert.deepEqual([asking.result, states(asking)], ['needs-trust', ASKING])
  assert.deepEqual(asking.hostKey, { type: 'ED25519', fingerprint: KEY.fingerprint })
  assert.equal(asking.hostKeySource, undefined)
  assert.equal(hostStep(asking).detail, '처음 연결하는 서버예요. 아래 지문이 서버의 것이 맞는지 확인해 주세요')
  // 묻는 동안에는 연결도 타이머도 없다
  await quiet(t, server)
  assert.equal(handles(), 0)
  const connections = server.seen.connections

  const before = run.seen.length
  const done = run.trust()
  assert.ok(done)
  assert.equal(run.trust(), undefined, '두 번째 신뢰는 통하지 않는다')
  const check = await done
  assert.equal(run.trust(), undefined, '끝난 확인')
  assert.deepEqual([check.result, states(check), check.hostKeySource], ['failed', PASSED, 'user'])
  assert.deepEqual(check.hostKey, asking.hostKey)
  assert.equal(hostStep(check).detail, '확인해 주신 지문과 같아요')
  assert.equal(check.steps[3]!.detail, '아직 확인할 수 없어요')
  for (const snapshot of run.seen.slice(before)) assert.match(states(snapshot), /^ok ok /)
  assert.equal(states(run.seen[before]!), 'ok ok running waiting waiting')
  await quiet(t, server)
  assert.equal(server.seen.connections, connections + 1)
  assert.deepEqual(server.seen.logins, [])
  assert.doesNotMatch(JSON.stringify(run.seen), /hunter2/)
})

test('onChange 안에서 바로 신뢰해도 된다', async (t) => {
  const server = await sshServer(t, [KEY])
  let next: Promise<ConnectionCheck> | undefined
  const run: ReturnType<typeof begin> = begin(server.port, {
    onChange: (c) => {
      if (c.result === 'needs-trust') next = run.trust()
    }
  })
  assert.equal((await run.done).result, 'needs-trust')
  assert.equal(states(await next!), PASSED)
  await quiet(t, server)
})

test('묻는 동안 취소', async (t) => {
  const server = await sshServer(t, [KEY])
  const run = begin(server.port)
  await run.done
  const connections = server.seen.connections
  run.cancel()
  const last = run.seen.at(-1)!
  assert.deepEqual([last.result, states(last), last.hostKey], ['cancelled', 'ok ok skipped skipped skipped', undefined])
  assert.equal(run.trust(), undefined)
  run.cancel()
  await quiet(t, server)
  assert.equal(server.seen.connections, connections)
})

test('신뢰한 뒤 다시 연결하는 중에 취소', async (t) => {
  const server = await sshServer(t, [KEY])
  const run = begin(server.port)
  await run.done
  const done = run.trust()!
  run.cancel()
  const check = await done
  assert.deepEqual([check.result, check.hostKey, check.hostKeySource], ['cancelled', undefined, undefined])
  await quiet(t, server)
})

test('신뢰하는 사이에 서버의 키가 바뀌면 막고, 다시 신뢰할 수 없다', async (t) => {
  const first = await sshServer(t, [KEY])
  const run = begin(first.port)
  await run.done
  await first.stop()
  const second = await sshServer(t, [OTHER], { port: first.port })
  const check = await run.trust()!
  assert.deepEqual([check.result, states(check), check.hostKey], ['failed', BLOCKED, undefined])
  assert.equal(hostStep(check).detail, '신뢰하는 사이에 서버의 지문이 달라져서 연결을 막았어요')
  assert.equal(hostStep(check).changedKey?.trusted.fingerprint, KEY.fingerprint)
  assert.equal(hostStep(check).changedKey?.received.fingerprint, OTHER.fingerprint)
  assert.equal(run.trust(), undefined)
  await quiet(t, second)
  assert.deepEqual(second.seen.logins, [])
})

test('신뢰한 뒤 서버가 사라지면 지문 단계가 연결 실패를 말한다', async (t) => {
  const server = await sshServer(t, [KEY])
  const run = begin(server.port)
  await run.done
  await server.stop()
  const check = await run.trust()!
  assert.deepEqual([states(check), hostStep(check).detail], [BLOCKED, `${server.port}번 포트가 연결을 거부했어요`])
  assert.equal(run.trust(), undefined)
})

test('앱이 신뢰한 지문: 같음, 다름, 종류만 다름', async (t) => {
  const server = await sshServer(t, [KEY])
  const home = makeHome(known(server.port, KEY))
  const same = await begin(server.port, { trusted: stored(KEY), home }).done
  assert.deepEqual([states(same), same.hostKeySource, hostStep(same).detail], [PASSED, 'app', '전에 신뢰한 지문과 같아요'])
  for (const [name, trusted] of [['다름', stored(OTHER)], ['종류만 다름', stored(RSA)]] as const) {
    const run = begin(server.port, { trusted, home })
    const check = await run.done
    assert.deepEqual([states(check), check.result, check.hostKey], [BLOCKED, 'failed', undefined], name)
    assert.equal(hostStep(check).detail, '전에 신뢰한 키와 달라서 연결을 막았어요')
    assert.deepEqual(hostStep(check).changedKey, { trusted, received: { type: 'ED25519', fingerprint: KEY.fingerprint } })
    assert.equal(run.trust(), undefined)
  }
  await quiet(t, server)
  assert.deepEqual(server.seen.logins, [])
})

test('아는 종류를 서버에 먼저 달라고 한다', async (t) => {
  const server = await sshServer(t, [KEY, RSA])
  const app = await begin(server.port, { trusted: stored(RSA) }).done
  assert.deepEqual([states(app), app.hostKey?.type], [PASSED, 'RSA 2048'])
  const file = await begin(server.port, { home: makeHome(known(server.port, RSA)) }).done
  assert.deepEqual([states(file), file.hostKeySource, file.hostKey?.type], [PASSED, 'known_hosts', 'RSA 2048'])
  const fresh = await begin(server.port).done
  assert.equal(fresh.hostKey?.type, 'ED25519')
  await quiet(t, server)
})

test('known_hosts의 여섯 가지 결과', async (t) => {
  const server = await sshServer(t, [KEY])
  const cases: [string, string | undefined, string, string | undefined][] = [
    ['같음', known(server.port, KEY), PASSED, 'known_hosts에 있는 지문과 같아요'],
    ['다름', known(server.port, OTHER), BLOCKED, 'known_hosts에 있는 키와 달라서 연결을 막았어요'],
    ['취소됨', known(server.port, KEY, '@revoked '), BLOCKED, 'known_hosts에서 취소한(@revoked) 키라서 연결을 막았어요'],
    ['없음', undefined, ASKING, undefined],
    ['다른 종류만', known(server.port, RSA), BLOCKED, 'known_hosts에 있는 키와 달라서 연결을 막았어요'],
    ['요청하지 않는 종류만', `[127.0.0.1]:${server.port} ssh-dss AAAAB3NzaC1kc3M=\n`, ASKING, undefined]
  ]
  for (const [name, file, expected, detail] of cases) {
    const run = begin(server.port, { home: makeHome(file) })
    const check = await run.done
    assert.equal(states(check), expected, name)
    if (detail) assert.equal(hostStep(check).detail, detail, name)
    if (name === '요청하지 않는 종류만') assert.match(hostStep(check).detail!, /다른 종류 키만/)
    if (name === '다른 종류만') assert.equal(hostStep(check).changedKey?.trusted.type, 'RSA 2048')
    if (name === '없음') assert.match(hostStep(check).detail!, /^처음 연결하는 서버/)
    if (name === '다름') assert.deepEqual(hostStep(check).changedKey?.trusted, { type: 'ED25519', fingerprint: OTHER.fingerprint })
    if (check.result === 'needs-trust') run.cancel()
    else assert.equal(run.trust(), undefined, name)
  }
  await quiet(t, server)
  assert.deepEqual(server.seen.logins, [])
})

test('신뢰한 지문이나 살아 있는 줄의 종류를 먼저 달라고 해서, 멀쩡한 서버를 막지 않는다', async (t) => {
  const server = await sshServer(t, [KEY, RSA])
  // 앱은 RSA를 신뢰했고 known_hosts에는 ED25519가 있다
  const app = await begin(server.port, { trusted: stored(RSA), home: makeHome(known(server.port, KEY)) }).done
  assert.deepEqual([states(app), app.hostKeySource, app.hostKey?.type], [PASSED, 'app', 'RSA 2048'])
  // 취소한 ED25519 줄과 살아 있는 RSA 줄
  const home = makeHome(known(server.port, OTHER, '@revoked ') + known(server.port, RSA))
  const file = await begin(server.port, { home }).done
  assert.deepEqual([states(file), file.hostKeySource, file.hostKey?.type], [PASSED, 'known_hosts', 'RSA 2048'])
  await quiet(t, server)
})

test('서명이 틀린 가짜 서버는 신뢰해도, known_hosts에 있어도 통과하지 못한다', async (t) => {
  const { publicKey } = generateKeyPairSync('ed25519')
  const server = await fakeSsh(t, { hostKey: publicKey, burst: true })
  const fingerprint = describeHostKey(server.blob)!.fingerprint
  // 지문을 묻지도 않는다
  const run = begin(server.port)
  const check = await run.done
  assert.deepEqual([states(check), hostStep(check).detail, check.hostKey], [BLOCKED, '서버가 이 키의 주인인지 확인되지 않아 연결을 막았어요', undefined])
  assert.equal(run.trust(), undefined)
  const trusted = await begin(server.port, { trusted: { type: 'ED25519', fingerprint } }).done
  assert.deepEqual([states(trusted), trusted.hostKey], [BLOCKED, undefined])
  await quiet(t, server)
  assert.ok(!server.received.includes(MSG.SERVICE_REQUEST) && !server.received.includes(MSG.USERAUTH_REQUEST))
})

test('지문이 통과하기 전에는 서버가 사용자 이름도 로그인 요청도 받지 않는다', async (t) => {
  const server = await fakeSsh(t, { burst: true })
  const run = begin(server.port)
  await run.done
  await sleep(50)
  // 서명까지 보고 끊는다. 로그인 서비스를 달라고만 했고 로그인 요청은 없다
  assert.deepEqual(server.received.filter((m) => m !== MSG.DISCONNECT), [MSG.KEXINIT, MSG.KEXDH_INIT, MSG.NEWKEYS, MSG.SERVICE_REQUEST])
  // 통과한 뒤에도 로그인 요청은 다음 조각의 일이다
  assert.equal(states(await run.trust()!), PASSED)
  await quiet(t, server)
  assert.ok(!server.received.includes(MSG.USERAUTH_REQUEST))
})

test('SSH가 아닌 포트와 닫힌 포트', async (t) => {
  const web = await practice(t)
  const run = begin(web.port, { timeoutSec: 1 })
  const check = await run.done
  // practice는 SSH 인사말만 보내고 멈춘다
  assert.deepEqual([states(check), hostStep(check).detail], [BLOCKED, '1초 안에 서버와 암호 연결을 맺지 못했어요'])
  assert.equal(run.trust(), undefined)
  assert.equal(states(await begin(await closedPort()).done), 'ok failed skipped skipped skipped')
  await quiet(t, web)
})

// 지문을 통과하지 못한 연결에는 로그인 정보가 가지 않는다
import assert from 'node:assert/strict'
import { Socket } from 'node:net'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { openVerified, type Handshake } from '../../../src/main/ssh/connection/client'
import { fakeSsh, MSG } from '../../helpers/fakeSsh'
import { after, live } from '../../helpers/net'
import { begin, PASSWORD, secrets, states } from '../../helpers/ssh-auth'
import { makeHome, makeKey } from '../../helpers/ssh-practice'

const password = { kind: 'password', saved: false } as const
const leaked = (sent: Buffer[]): boolean => Buffer.concat(sent).includes(Buffer.from(PASSWORD))

test('거절한 뒤 KEXDH_REPLY·NEWKEYS·SERVICE_ACCEPT를 한 덩어리로 보내도 제공자를 부르지 않는다', async (t) => {
  const stored = makeKey()
  for (const options of [{}, { trusted: { type: 'ED25519', fingerprint: stored.fingerprint, trustedAt: 1 } }]) {
    const server = await fakeSsh(t, { burst: true })
    const vault = secrets({ password: PASSWORD })
    const run = begin(server.port, stored, password, { ...options, home: () => makeHome(), secrets: vault.source })
    const check = await run.done
    assert.ok(check.result === 'needs-trust' || check.result === 'failed')
    run.cancel()
    await sleep(50)
    assert.deepEqual(vault.asked, [])
    assert.ok(!leaked(server.sent))
    assert.ok(!server.received.includes(MSG.USERAUTH_REQUEST))
    // 물을 지문은 서명까지 받아 보느라 로그인 서비스를 달라고 한다. 막은 것은 그것도 없다
    assert.equal(server.received.includes(MSG.SERVICE_REQUEST), check.result === 'needs-trust')
  }
})

test('공개 키만 베낀 서버(서명 틀림)에도 제공자를 부르지 않는다', async (t) => {
  const real = makeKey()
  const { publicKey } = (await import('node:crypto')).generateKeyPairSync('ed25519')
  const server = await fakeSsh(t, { hostKey: publicKey, burst: true })
  const { fingerprintOf } = await import('../../../src/main/ssh/trust/hostKey')
  const vault = secrets({ password: PASSWORD })
  const trusted = { type: 'ED25519', fingerprint: fingerprintOf(server.blob), trustedAt: 1 }
  const check = await begin(server.port, real, password, { trusted, secrets: vault.source }).done
  assert.equal(states(check), 'ok ok failed skipped skipped')
  assert.deepEqual(vault.asked, [])
  assert.ok(!leaked(server.sent))
})

/**
 * ssh2 대신 정해진 순서로 콜백만 부른다. 지금의 ssh2에서는 'error'가 먼저 와서 가려지는
 * 겹 방어를 하나씩 따로 본다
 */
function scripted(t: TestContext) {
  const sent: unknown[] = []
  const nothing = (..._args: unknown[]): void => {}
  const protocol = { _handlers: { USERAUTH_FAILURE: nothing, DISCONNECT: nothing, CHANNEL_DATA: nothing, CHANNEL_EXTENDED_DATA: nothing, CHANNEL_OPEN_CONFIRMATION: nothing } }
  let config!: Record<string, any>
  let client!: ssh2.Client
  t.mock.method(ssh2.Client.prototype, 'connect', function (this: ssh2.Client, given: Record<string, any>) {
    client = this
    config = given
    // 실패하면 ssh2처럼 authHandler를 다시 부른다
    protocol._handlers.USERAUTH_FAILURE = () => void config['authHandler'](null, null, next)
    ;(this as unknown as { _protocol: unknown })._protocol = protocol
    return this
  })
  const next = (auth: unknown): void => void sent.push(auth)
  return {
    sent,
    open: () => openVerified({ socket: new Socket(), username: 'u', algorithms: [], hostVerifier: (key) => key.toString() === 'good', signal: after(500) }),
    verify: (key: string): boolean => config['hostVerifier'](Buffer.from(key)),
    handshake: () => void client.emit('handshake', {} as never),
    auth: () => void config['authHandler'](null, null, next),
    /** 서버가 "이 방식들을 받는다"고 거절 */
    refuse: (methods: string[]) => void protocol._handlers.USERAUTH_FAILURE(null, methods, false),
    keys: () => Object.keys(config).sort()
  }
}

const code = (result: Handshake): string => (result.ok ? 'ok' : result.code)

test('authHandler는 거절·통과·서명 확인을 직접 다시 본다', async (t) => {
  const cases: [string, (s: ReturnType<typeof scripted>) => void, string][] = [
    ['거절한 뒤', (s) => (s.verify('bad'), s.handshake(), s.auth()), 'rejected'],
    ['지문을 본 적이 없음', (s) => (s.handshake(), s.auth()), 'rejected'],
    ['서명 확인 전', (s) => (s.verify('good'), s.auth()), 'rejected'],
    ['모두 지남', (s) => (s.verify('good'), s.handshake(), s.auth()), 'ok']
  ]
  for (const [name, play, expected] of cases) {
    const script = scripted(t)
    const opening = script.open()
    play(script)
    assert.equal(code(await opening), expected, name)
    assert.deepEqual(script.sent, [], name)
    t.mock.restoreAll()
  }
})

test('연결 설정에 로그인 정보를 넣지 않는다', async (t) => {
  const script = scripted(t)
  const opening = script.open()
  assert.deepEqual(script.keys(), ['algorithms', 'authHandler', 'hostVerifier', 'readyTimeout', 'sock', 'username'])
  script.auth()
  await opening
})

async function verified(t: TestContext) {
  const script = scripted(t)
  const opening = script.open()
  script.verify('good')
  script.handshake()
  script.auth()
  const result = await opening
  assert.ok(result.ok)
  return { script, connection: result.connection }
}

test('통과한 뒤에 키를 다시 바꾸다 거절되면 제공자도 부르지 않고 보내지 않는다', async (t) => {
  const { script, connection } = await verified(t)
  assert.equal(script.verify('other'), false)
  let asked = 0
  const result = await connection.login({ want: 'password', provide: async () => void asked++ as undefined, signal: after(300) })
  assert.deepEqual([result, asked, script.sent], [{ ok: false, code: 'host-key-changed' }, 0, []])
})

test('로그인 정보를 기다리는 사이에 거절되면 보내지 않는다', async (t) => {
  const { script, connection } = await verified(t)
  const running = connection.login({
    want: 'password',
    provide: async () => {
      script.verify('other')
      return { type: 'password', password: PASSWORD }
    },
    signal: after(300)
  })
  await sleep(20)
  script.refuse(['password'])
  assert.deepEqual(await running, { ok: false, code: 'host-key-changed' })
  assert.deepEqual(script.sent, [{ type: 'none', username: 'u' }])
})

test('닫은 연결로는 보내지 않는다', async (t) => {
  const { script, connection } = await verified(t)
  connection.close()
  const result = await connection.login({ want: 'password', provide: async () => undefined, signal: live() })
  assert.equal(result.ok, false)
  assert.deepEqual(script.sent, [])
})

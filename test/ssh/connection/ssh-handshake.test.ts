// ssh2 연결을 만드는 곳. 모두 127.0.0.1의 연습용 서버
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { timeoutReason } from '../../../src/main/ssh/connection/abort'
import { openVerified, type VerifiedOptions } from '../../../src/main/ssh/connection/client'
import { algorithmsFor } from '../../../src/main/ssh/trust/hostKey'
import { fakeSsh, MSG, sshBlob } from '../../helpers/fakeSsh'
import { after, handles, live } from '../../helpers/net'
import { until } from '../../helpers/pool'
import { makeKey, sshServer } from '../../helpers/ssh-practice'

const open = (port: number, hostVerifier: VerifiedOptions['hostVerifier'], signal = after(5000)) =>
  openVerified({ socket: connect(port, '127.0.0.1'), username: 'secret-user', algorithms: algorithmsFor([]), hostVerifier, signal })
const code = async (...args: Parameters<typeof open>): Promise<string> => {
  const result = await open(...args)
  if (result.ok) result.connection.close()
  return result.ok ? 'ok' : result.code
}

test('가짜 서버가 제대로 서명하면 통과하고, 그때까지 로그인 요청은 없다', async (t) => {
  for (const burst of [false, true]) {
    const server = await fakeSsh(t, { burst })
    const seen: Buffer[] = []
    assert.equal(await code(server.port, (key) => Boolean(seen.push(key))), 'ok')
    assert.deepEqual(seen, [server.blob])
    // 연결이 닫힌 뒤에는 더 올 것이 없다
    await until(() => server.sockets.size === 0, '서버에 남은 연결')
    // SERVICE_REQUEST에는 사용자 이름이 없다
    assert.deepEqual(server.received, [MSG.KEXINIT, MSG.KEXDH_INIT, MSG.NEWKEYS, MSG.SERVICE_REQUEST])
  }
})

test('공개 키만 베낀 서버는 서명이 틀려서 통과하지 못하고 아무 요청도 받지 못한다', async (t) => {
  const real = makeKey()
  const { publicKey } = (await import('node:crypto')).generateKeyPairSync('ed25519')
  for (const burst of [false, true]) {
    const server = await fakeSsh(t, { hostKey: publicKey, burst })
    assert.deepEqual(server.blob, sshBlob(publicKey))
    assert.notDeepEqual(server.blob, real.blob)
    // 지문은 진짜 것으로 보이니 hostVerifier는 통과한다
    assert.equal(await code(server.port, () => true), 'bad-signature')
    await until(() => server.sockets.size === 0, '서버에 남은 연결')
    assert.ok(!server.received.includes(MSG.SERVICE_REQUEST) && !server.received.includes(MSG.USERAUTH_REQUEST))
  }
})

test('거절하면 서버가 뒤이어 보낸 답까지 있어도 통과하지 않는다', async (t) => {
  for (const burst of [false, true]) {
    for (const verdict of [() => false, () => 'yes' as unknown as boolean, () => Promise.resolve(true) as unknown as boolean, () => undefined as unknown as boolean, () => { throw new Error('x') }]) {
      const server = await fakeSsh(t, { burst })
      assert.equal(await code(server.port, verdict), 'rejected')
      await until(() => server.sockets.size === 0, '서버에 남은 연결')
      assert.deepEqual(server.received.filter((m) => m !== MSG.DISCONNECT), [MSG.KEXINIT, MSG.KEXDH_INIT])
    }
  }
})

test('hostVerifier 없이는 만들 수 없고, ssh2 연결을 만드는 곳은 ssh/connection/client.ts 하나다', () => {
  const socket = {} as Socket
  // @ts-expect-error hostVerifier가 없으면 타입 검사에서 걸린다
  assert.throws(() => openVerified({ socket, username: 'u', algorithms: [], signal: live() }), TypeError)
  const root = join(import.meta.dirname, '../../../src')
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
  const using = files.filter((f) => /new ssh2\.Client|new Client\(/.test(readFileSync(join(root, f), 'utf8')))
  assert.deepEqual(using.map((f) => f.replaceAll('\\', '/')), ['main/ssh/connection/client.ts'])
  const client = readFileSync(join(root, 'main/ssh/connection/client.ts'), 'utf8')
  // 로그인 정보는 연결 설정에 넣지 않는다
  assert.doesNotMatch(client, /^\s+(password|privateKey|passphrase|agent|tryKeyboard|debug)\s*[:,]/m)
})

test('키를 다시 바꿀 때도 처음 통과한 키만 받는다', async (t) => {
  const key = makeKey()
  const server = await sshServer(t, [key])
  let asked = 0
  const socket = connect(server.port, '127.0.0.1')
  const result = await openVerified({ socket, username: 'u', algorithms: algorithmsFor([]), hostVerifier: () => ++asked === 1, signal: after(5000) })
  assert.ok(result.ok)
  const rekey = (): Promise<void> => new Promise((resolve) => server.clients[0]!.rekey(() => resolve()))
  await rekey()
  // 같은 키는 다시 묻지 않고 통과하고 연결이 살아 있다
  assert.deepEqual([asked, socket.destroyed], [1, false])
  // 서버가 다른 키로 바꿔서 다시 키를 교환한다
  const other = makeKey()
  const ssh2 = (await import('ssh2')).default
  const protocol = (server.clients[0] as unknown as { _protocol: { _hostKeys: Record<string, unknown> } })._protocol
  protocol._hostKeys['ssh-ed25519'] = ssh2.utils.parseKey(other.private)
  void rekey().catch(() => {})
  // 우리 소켓을 본다. 연습용 서버는 키 교환 중에 끊긴 것을 늦게 알기도 한다
  for (let i = 0; i < 100 && !socket.destroyed; i++) await sleep(20)
  assert.equal(socket.destroyed, true)
  assert.equal(server.seen.logins.length, 0)
  result.connection.close()
})

test('키 교환 방식은 허용 목록만 내민다 (처음과 rekey)', async (t) => {
  const offers: string[] = []
  const server = await sshServer(t, [makeKey()], {
    debug: (line) => {
      // ssh2의 서버는 줄 앞에 연결 번호를 붙인다
      const offer = /Handshake: \(remote\) KEX method: (.*)$/.exec(line)?.[1]
      if (offer) offers.push(offer)
    }
  })
  const result = await open(server.port, () => true)
  assert.ok(result.ok)
  await new Promise<void>((resolve) => server.clients[0]!.rekey(() => resolve()))
  result.connection.close()
  assert.equal(offers.length, 2)
  for (const offer of offers) {
    // ext-info-c와 kex-strict는 방식이 아니라 ssh2가 붙이는 표시다
    assert.deepEqual(offer.split(',').filter((name) => !/^(ext-info-c|kex-strict-)/.test(name)), [
      'curve25519-sha256',
      'curve25519-sha256@libssh.org',
      'ecdh-sha2-nistp256',
      'ecdh-sha2-nistp384',
      'ecdh-sha2-nistp521'
    ])
    assert.match(offer, /kex-strict-c-v00@openssh\.com/)
  }
})

test('SHA-1 ssh-rsa만 주는 서버는 연결하지 않는다', async (t) => {
  const server = await sshServer(t, [makeKey('rsa', 2048)], { hostKeyAlgorithms: ['ssh-rsa'] })
  let asked = 0
  assert.equal(await code(server.port, () => Boolean(++asked)), 'no-common')
  assert.equal(asked, 0)
})

/** 받은 것과 상관없이 정해진 대로 구는 TCP 서버 */
async function rude(t: TestContext, behave: (socket: Socket) => void): Promise<number> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {}).on('close', () => sockets.delete(socket))
    behave(socket)
    // 읽어야 상대가 끊은 것을 안다
    socket.resume()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

/** 암호를 맺기 전에 SSH_MSG_DISCONNECT를 보낸다. 글은 서버 마음대로다 */
function disconnect(socket: Socket, text: string): void {
  const u32 = (n: number): Buffer => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n])
  const desc = Buffer.from(text)
  // 번호 1, 이유 2(protocol error), 글, 언어
  const payload = Buffer.concat([Buffer.from([1]), u32(2), u32(desc.length), desc, u32(0)])
  let pad = 8 - ((5 + payload.length) % 8)
  if (pad < 4) pad += 8
  socket.write('SSH-2.0-rude\r\n')
  socket.write(Buffer.concat([u32(1 + payload.length + pad), Buffer.from([pad]), payload, Buffer.alloc(pad)]))
}

const CASES: [string, (socket: Socket) => void, string][] = [
  ['끊으며 방식이 안 맞는 척', (s) => disconnect(s, 'Handshake failed: no matching host key format'), 'closed'],
  ['끊으며 서명이 틀린 척', (s) => disconnect(s, 'Handshake failed: signature verification failed'), 'closed'],
  ['웹 서버', (s) => s.once('data', () => s.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')), 'not-ssh'],
  ['말없이 있는 웹 서버', (s) => s.write('220 ready\r\n'), 'not-ssh'],
  ['아무 말 없음', () => {}, 'silent'],
  ['인사말만 보내고 멈춤', (s) => s.write('SSH-2.0-stuck\r\n'), 'stalled'],
  ['바로 끊음', (s) => s.end(), 'closed-early'],
  ['RST', (s) => s.resetAndDestroy(), 'closed-early'],
  ['접속이 많아 거절', (s) => s.end('Exceeded MaxStartups\r\n'), 'closed-early'],
  ['벌점으로 거절', (s) => s.end('Not allowed at this time\r\n'), 'closed-early'],
  ['인사말 뒤에 끊음', (s) => s.end('SSH-2.0-bye\r\n'), 'closed'],
  ['아주 긴 한 줄', (s) => s.write('a'.repeat(1_000_000)), 'not-ssh'],
  ['아주 긴 인사말', (s) => s.write('hello\r\n'.repeat(100_000)), 'not-ssh'],
  ['아주 긴 SSH 이름', (s) => s.write(`SSH-2.0-${'a'.repeat(100_000)}\r\n`), 'not-ssh'],
  ['쓰레기', (s) => s.write('SSH-2.0-junk\r\n' + 'z'.repeat(64)), 'closed']
]

test('SSH가 아니거나 버릇없는 서버는 이유를 가려서 실패하고 소켓이 남지 않는다', async (t) => {
  await sleep(300)
  const before = handles()
  for (const [name, behave, expected] of CASES) {
    const port = await rude(t, behave)
    let asked = 0
    assert.equal(await code(port, () => Boolean(++asked), after(700)), expected, name)
    assert.equal(asked, 0, name)
  }
  await until(() => handles() <= before, '남은 타이머와 소켓')
})

test('취소와 시간 초과', async (t) => {
  const port = await rude(t, () => {})
  assert.equal(await code(port, () => true, after(50, new DOMException('', 'AbortError'))), 'cancelled')
  assert.equal(await code(port, () => true, AbortSignal.abort()), 'cancelled')
  assert.equal(await code(port, () => true, AbortSignal.abort(timeoutReason())), 'silent')
})

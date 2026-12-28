// 포트 연결. 느림, 응답 없음, 가는 길 없음은 dial을 바꿔 끼워서 만든다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { Socket, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import ssh2 from 'ssh2'
import { timeoutReason } from '../../../src/main/ssh/connection/abort'
import { connectPort } from '../../../src/main/ssh/connection/connect'
import { after, BANNER, fakeNet, firstData, live, practice, v4, v6 } from '../../helpers/net'
import { tempDir } from '../../helpers/temp'

test('연 연결을 넘긴다. 먼저 온 인사말이 남아 있고 우리 리스너는 남지 않는다', async (t) => {
  for (const host of ['127.0.0.1', '::1']) {
    const server = await practice(t, host)
    const result = await connectPort([host === '::1' ? v6(host) : v4(host)], server.port, { signal: live() })
    assert.ok(result.ok)
    assert.equal(result.connection.address, host)
    assert.ok(result.connection.ms >= 0)
    await sleep(50)
    const socket = result.connection.release()
    assert.deepEqual([socket.listenerCount('data'), socket.listenerCount('connect'), socket.readableFlowing], [0, 0, null])
    // net.Socket이 스스로 거는 'error' 말고는 없다
    assert.equal(socket.listenerCount('error'), new Socket().listenerCount('error'))
    assert.equal(await firstData(socket), BANNER)
    socket.destroy()
  }
})

test('넘긴 소켓으로 ssh2가 그대로 인사하고 암호화를 맺는다', async (t) => {
  const key = join(tempDir(), 'host')
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key])
  const server = new ssh2.Server({ hostKeys: [readFileSync(key)] }, (client) => {
    client.on('error', () => {}).on('authentication', (context) => context.accept())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const result = await connectPort([v4('127.0.0.1')], (server.address() as AddressInfo).port, { signal: live() })
  assert.ok(result.ok)
  // 서버의 인사말이 소켓에 쌓일 틈
  await sleep(50)
  const client = new ssh2.Client()
  await new Promise<void>((resolve, reject) => {
    client.once('ready', resolve).once('error', reject)
    client.connect({ sock: result.connection.release(), username: 'me', readyTimeout: 3000 })
  })
  client.end()
})

test('넣어 준 dial의 소켓에도 Nagle을 끈다', async (t) => {
  const { port } = await practice(t)
  const asked: unknown[] = []
  const dial = (address: string, to: number): Socket => {
    const socket = new Socket()
    socket.setNoDelay = (on?: boolean) => (asked.push(on), socket)
    return socket.connect(to, address)
  }
  const result = await connectPort([v4('127.0.0.1')], port, { signal: after(1000), dial })
  assert.ok(result.ok)
  result.connection.close()
  assert.deepEqual(asked, [true])
})

test('주소가 여럿이면 하나가 막혀도 다른 것으로 붙는다', async (t) => {
  const server = await practice(t)
  // ::1에는 듣는 것이 없어 거절된다
  const real = await connectPort([v6('::1'), v4('127.0.0.1')], server.port, { signal: live() })
  assert.ok(real.ok && real.connection.address === '127.0.0.1')
  real.connection.close()

  const silent = fakeNet({ '127.0.0.2': {}, '127.0.0.3': { ms: 10 } })
  const second = await connectPort([v4('127.0.0.2'), v4('127.0.0.3')], 22, { signal: after(1000), dial: silent.dial, staggerMs: 20 })
  assert.ok(second.ok && second.connection.address === '127.0.0.3')
  assert.equal(silent.made[0]!.socket.destroyed, true)
  second.connection.close()
})

test('왕복 1초인 서버는 주소가 여럿이어도 붙는다. 앞의 시도를 끊지 않는다', async () => {
  const slow = fakeNet({ '::1': { ms: 1000 }, '127.0.0.2': { ms: 1000 } })
  const result = await connectPort([v6('::1'), v4('127.0.0.2')], 22, { signal: after(3000), dial: slow.dial })
  assert.ok(result.ok && result.connection.address === '::1')
  assert.ok(result.connection.ms >= 990)
  assert.deepEqual(slow.made.map((m) => [m.address, m.socket.destroyed]), [['::1', false], ['127.0.0.2', true]])
  result.connection.close()
})

test('모두 실패하면 가장 알려주는 것이 많은 이유를 고른다', async () => {
  const code = async (plan: Record<string, { ms?: number; code?: string }>, signal = after(60)) => {
    const net = fakeNet(plan)
    const addresses = Object.keys(plan).map(v4)
    const result = await connectPort(addresses, 22, { signal, dial: net.dial, staggerMs: 10 })
    assert.ok(!result.ok)
    assert.ok(net.made.every((m) => m.socket.destroyed))
    return [result.code, result.address]
  }
  const unreachable = { ms: 1, code: 'ENETUNREACH' }
  const refused = { ms: 1, code: 'ECONNREFUSED' }
  assert.deepEqual(await code({ '127.0.0.2': unreachable, '127.0.0.3': refused }), ['ECONNREFUSED', '127.0.0.3'])
  assert.deepEqual(await code({ '127.0.0.2': refused, '127.0.0.3': {} }), ['ECONNREFUSED', '127.0.0.2'])
  // 응답이 없던 주소를 알려준다. 먼저 실패한 주소가 아니라
  assert.deepEqual(await code({ '127.0.0.2': unreachable, '127.0.0.3': {} }), ['ETIMEDOUT', '127.0.0.3'])
  assert.equal((await code({ '127.0.0.2': unreachable, '127.0.0.3': { ms: 1, code: 'EHOSTUNREACH' } }))[0], 'EHOSTUNREACH')
  assert.deepEqual(await code({ '127.0.0.2': {} }, after(20, new DOMException('', 'AbortError'))), ['CANCELLED', ''])
  assert.equal((await code({ '127.0.0.2': {} }, AbortSignal.abort(timeoutReason())))[0], 'ETIMEDOUT')
})

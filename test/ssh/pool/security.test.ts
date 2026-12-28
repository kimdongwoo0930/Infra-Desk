// 로그인한 서버가 이상하게 굴 때. 앱이 죽거나, 연결이 남거나, 거듭 로그인하지 않아야 한다
import assert from 'node:assert/strict'
import type { Socket } from 'node:net'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { proxy, server, setup, until, WIN } from '../../helpers/pool'
import { PASSWORD } from '../../helpers/ssh-auth'
import { unsentMaxBytes } from '../../../src/main/config/ssh'

/** 연습 서버 쪽 연결의 속 */
interface Inside {
  _sock: Socket
  _protocol: {
    disconnect(reason: number): void
    channelOpenConfirm(remote: number, ...rest: unknown[]): void
    channelEOF(id: number): void
    channelData(id: number, data: Buffer): void
    channelExtData(id: number, data: Buffer, type: number): void
    requestFailure(): void
    ping(): void
  }
}

/** 이쪽에서 그 포트로 연 소켓 가운데 살아 있는 것 */
const mine = (port: number): Socket[] =>
  (process as unknown as { _getActiveHandles(): Socket[] })
    ._getActiveHandles()
    .filter((h) => h?.constructor?.name === 'Socket' && h.remotePort === port && !h.destroyed)

/** 채널을 끝낸 뒤에 데이터를 한 덩어리로 더 보낸다 */
function afterEof(inside: Inside, channel: number): void {
  inside._protocol.channelEOF(channel)
  inside._protocol.channelExtData(channel, Buffer.from('x'), 1)
  inside._protocol.channelData(channel, Buffer.from('x'))
}

test('채널 EOF 뒤에 온 데이터는 버린다 (명령을 받은 뒤)', async (t) => {
  const ssh = await server(t, {
    exec: (_command, channel) => {
      const { _client, outgoing } = channel as unknown as { _client: Inside; outgoing: { id: number } }
      _client._sock.cork()
      afterEof(_client, outgoing.id)
      _client._sock.uncork()
    }
  })
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await sleep(200)
  assert.equal(s.status(saved.id)?.kind, 'connected')
})

test('채널 EOF 뒤에 온 데이터는 버린다 (채널을 다 열기 전)', async (t) => {
  const ssh = await server(t, {
    onConnection: (connection) => {
      const inside = connection as unknown as Inside
      const p = inside._protocol
      const confirm = p.channelOpenConfirm.bind(p)
      p.channelOpenConfirm = (remote, ...rest) => {
        inside._sock.cork()
        confirm(remote, ...rest)
        afterEof(inside, remote)
        inside._sock.uncork()
      }
    }
  })
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await sleep(700)
  assert.ok(s.status(saved.id))
})

for (const reason of [11, 2]) {
  test(`로그인 성공과 끊김(${reason})이 한 덩어리로 오고 소켓은 열어 둬도, "연결됨"으로 굳거나 소켓이 남지 않는다`, async (t) => {
    const ssh = await server(t, {
      onAuth: (context, connection) => {
        const inside = connection as unknown as Inside
        inside._sock.cork()
        context.accept()
        inside._protocol.disconnect(reason)
        inside._sock.uncork()
        return true
      }
    })
    const front = await proxy(t, ssh.port)
    const s = setup(t, [front.port], { keepalive: { intervalMs: 50, countMax: 2 } })
    const saved = await s.save(s.draft(front.port, { password: PASSWORD }))
    s.pool.start()
    await s.is(saved.id, 'unreachable')
    await sleep(200)
    assert.equal(ssh.logins(), 2)
    assert.equal(mine(front.port).length, 0)
  })
}

test('깨어난 뒤의 유예에도, 붙자마자 끊는 서버에 거듭 로그인하지 않는다', async (t) => {
  const ssh = await server(t, { onConnection: (connection) => void connection.on('ready', () => connection.end()) })
  const s = setup(t, [ssh.port])
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'unreachable')
  const before = ssh.logins()
  s.pool.sleep()
  s.pool.wake()
  // 유예 안의 다시 하기는 3초 간격
  await sleep(4000)
  assert.equal(ssh.logins() - before, 1)
  assert.equal(s.status(saved.id)?.kind, 'unreachable')
})

test('서버가 답은 읽지 않고 답할 것만 보내면, 쌓이기 전에 끊는다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port], { keepalive: { intervalMs: 300, countMax: 2 } })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'connected')
  await sleep(200)
  const inside = ssh.connections[0] as unknown as Inside
  const theirs = inside._sock
  theirs.pause()
  theirs.removeAllListeners('data')
  theirs.on('error', () => {})
  const ours = mine(ssh.port)[0]!
  // 커널이 더 받지 않는 것처럼: 보낸 것이 끝나지 않는다. 루프백의 상대 커널은 계속 받아 줘서(Recv-Q 11MB) 앱에 쌓이지 않는다
  const stuck = ours as unknown as { _write: unknown; _writev: unknown }
  stuck._write = stuck._writev = () => {}
  let most = 0
  const began = performance.now()
  // 커널이 먼저 얼마를 받아 주는지는 OS마다 다르다(Windows는 많이 받는다). 시간이 아니라 끊길 때까지 보낸다
  while (performance.now() - began < 90_000 && !ours.destroyed && ours.writableLength < 20e6) {
    // 살피는 신호의 답인 척
    inside._protocol.requestFailure()
    for (let i = 0; i < 500 && theirs.writableLength < 1e6; i++) inside._protocol.ping()
    if (theirs.writableLength >= 1e6) await sleep(5)
    else await new Promise((resolve) => setImmediate(resolve))
    most = Math.max(most, ours.writableLength)
  }
  assert.ok(ours.destroyed, `끊지 않았어요. 쌓인 답 ${Math.round(most / 1e6)}MB`)
  assert.ok(most < 12e6, `쌓인 답 ${Math.round(most / 1e6)}MB`)
  // 살피는 신호가 아니라 쌓인 양 때문에 끊긴 것
  assert.ok(most > unsentMaxBytes / 2, `쌓이기 전에 끊겼어요. ${most}`)
  await until(() => s.status(saved.id)?.kind !== 'connected', '끊긴 상태')
})

test('키체인이 답하지 않으면 "응답 없음"이 아니라 "입력 필요"이고, 저절로 다시 하지 않는다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port], {
    wrap: (data) => ({ ...data, secrets: { ...data.secrets, serverPassword: () => new Promise<never>(() => {}) } })
  })
  await s.data.settings.update({ servers: { checkTimeoutSec: 3 } })
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  s.pool.start()
  await s.is(saved.id, 'input-needed')
  assert.deepEqual(s.status(saved.id), { kind: 'input-needed', need: 'keychain' })
  assert.equal(s.pool.scheduled(), 0)

  const id = s.recheck(saved.id)
  await until(() => s.events.some((c) => c.id === id && c.result === 'failed'), '확인 실패')
  const step = s.events.findLast((c) => c.id === id)!.steps.find((x) => x.state === 'failed')!
  assert.equal(step.reason, 'keychain-silent')
  assert.match(step.detail!, /키체인이 답하지 않았어요/)
})

test('확인에 쓴 것과 다른 비밀번호를 저장하면, 그 연결도 결과도 넘기지 않고 새로 연결한다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port])
  const id = s.start(s.draft(ssh.port, { password: PASSWORD }))
  await s.checkDone(id)
  const saved = await s.checks.save(WIN, s.draft(ssh.port, { password: 'wrong-one' }), id)
  assert.ok(saved.ok)
  await s.is(saved.value.id, 'auth-failed')
  assert.equal(ssh.logins(), 2)
  await until(() => ssh.sockets.size === 0, '확인 때의 연결이 닫힘')
})

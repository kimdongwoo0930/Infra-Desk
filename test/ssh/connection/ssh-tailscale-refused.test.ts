// Tailscale SSH가 거절하는 모양: 배너를 보내고 실패 답 없이 끊는다. 진짜 Tailscale 서버는 쓰지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authStep, begin, loginServer, sendBanner, USER, type Policy } from '../../helpers/ssh-auth'
import { HOST, setup, until } from '../../helpers/pool'

const tailscale = { kind: 'tailscale-ssh' } as const
const NAME = 'box.tail1.ts.net'
const SECRET = 'tailscale: SERVER-SECRET-TEXT\n'
const REFUSED = 'Tailscale SSH가 로그인을 받아 주지 않았어요'
const TODO = [`사용자 이름이 이 서버에 있는지 확인해 주세요 (지금 ${USER})`, 'Tailscale 관리 화면의 SSH 규칙에서 이 사용자를 허용했는지 확인해 주세요']
const CHECK_USER = `사용자 이름이 맞는지 확인해 주세요 (지금 ${USER})`

type Inner = { _sock: { destroy(): void; resetAndDestroy(): void }; _protocol: { disconnect(reason: number): void } }
const cut = (how: 'end' | 'reset' | 'disconnect', banner = true): Policy => ({
  onNone: (_context, connection) => {
    if (banner) sendBanner(connection, SECRET)
    const { _sock, _protocol } = connection as unknown as Inner
    setTimeout(() => {
      if (how === 'disconnect') _protocol.disconnect(2)
      if (how === 'reset') _sock.resetAndDestroy()
      else _sock.destroy()
    }, 50)
    return true
  }
})

test('배너를 보내고 서버가 끝내면 로그인 거절. 배너의 글은 옮기지 않는다', async (t) => {
  for (const how of ['end', 'disconnect'] as const) {
    const server = await loginServer(t, HOST, cut(how))
    const run = begin(server.port, HOST, tailscale)
    const check = await run.done
    const step = authStep(check)
    assert.deepEqual([step.detail, step.todo, step.fix, step.down, run.down()], [REFUSED, TODO, 'user', undefined, undefined], how)
    assert.doesNotMatch(JSON.stringify(run.seen), /SERVER-SECRET/)
  }
})

test('배너 없이 끊기거나 RST로 끊기면 닿지 못한 것. 사용자 이름 확인을 더한다', async (t) => {
  for (const [how, banner] of [['end', false], ['reset', true]] as const) {
    const server = await loginServer(t, HOST, cut(how, banner))
    const run = begin(server.port, HOST, tailscale)
    const step = authStep(await run.done)
    assert.equal(step.detail, '로그인하는 동안 서버가 연결을 끊었어요', how)
    assert.equal(step.todo!.at(-1), CHECK_USER, how)
    assert.equal(run.down(), 'refused', how)
  }
})

test('시간이 다 된 것도 사용자 이름 확인을 더한다', async (t) => {
  const server = await loginServer(t, HOST, { onNone: () => true })
  const run = begin(server.port, HOST, tailscale, { timeoutSec: 1 })
  assert.deepEqual(authStep(await run.done).todo, [CHECK_USER])
  assert.equal(run.down(), 'timeout')
})

test('안내만 온 거절에도 사용자 이름을 본다', async (t) => {
  const server = await loginServer(t, HOST, {
    onNone: (context, connection) => {
      sendBanner(connection, SECRET)
      context.reject([], true)
      return true
    }
  })
  assert.ok(authStep(await begin(server.port, HOST, tailscale).done).hints!.includes(`사용자 이름이 이 서버에 있는지 (지금 ${USER})`))
})

test('Tailscale 주소에서 키 방식을 골라도 거절은 "인증 실패"이고 저절로 다시 하지 않는다', async (t) => {
  const server = await loginServer(t, HOST, cut('end'))
  const s = setup(t, [], {
    knownHosts: `[${NAME}]:${server.port} ${HOST.line}\n`,
    tailscaleOn: () => true,
    lookup: async () => [{ address: '127.0.0.1', family: 4 }]
  })
  for (const auth of [{ kind: 'password', saved: false } as const, tailscale]) {
    const { id } = await s.save(s.draft(server.port, { name: auth.kind, host: NAME }, auth))
    s.pool.saved(id, undefined)
    await until(() => s.status(id)?.kind !== 'checking' && s.status(id) !== undefined, auth.kind)
    const status = s.status(id)!
    assert.ok(status.kind === 'auth-failed', `${auth.kind}: ${status.kind}`)
    assert.equal(status.detail, REFUSED)
  }
  assert.equal(s.pool.scheduled(), 0)
})

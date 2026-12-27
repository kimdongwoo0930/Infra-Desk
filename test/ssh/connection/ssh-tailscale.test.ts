// Tailscale SSH: none 로그인과 브라우저 확인 배너. 진짜 Tailscale 서버는 쓰지 않는다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { loginUrlIn } from '../../../src/main/ssh/connection/banner'
import { LOGGED_IN } from '../../../src/main/ssh/check/reasons'
import { handles } from '../../helpers/net'
import { until } from '../../helpers/pool'
import { authStep, begin, DENIED, LOGGED, loginServer, secrets, sendBanner, states, type Policy } from '../../helpers/ssh-auth'
import { makeKey } from '../../helpers/ssh-practice'

const HOST = makeKey()
const tailscale = { kind: 'tailscale-ssh' } as const
const URL_A = 'https://login.tailscale.com/a/1a2b3c4d5e'
const BANNER = `# Tailscale SSH requires an additional check.\n# To authenticate, visit: ${URL_A}\nSERVER-SECRET-TEXT\n`

test('배너에서 Tailscale 로그인 주소만 고른다', () => {
  for (const [banner, expected] of [
    [BANNER, URL_A],
    [`\x1b[32m${URL_A}\x1b[0m`, URL_A],
    [`"${URL_A}" <${URL_A}>`, URL_A],
    [`https://evil.example/ 그리고 ${URL_A}`, URL_A],
    [`${URL_A}\u0007\u0000rest`, URL_A],
    ['http://login.tailscale.com/a/x', undefined],
    ['https://login.tailscale.com.evil.example/a/x', undefined],
    ['https://evil.example/https%3A%2F%2Flogin.tailscale.com/', undefined],
    ['https://login.tailscale.com@evil.example/a/x', undefined],
    ['https://user@login.tailscale.com/a/x', undefined],
    ['https://user:pw@login.tailscale.com/a/x', undefined],
    ['https://login.tailscale.com:8443/a/x', undefined],
    ['https://LOGIN.tailscale.com/a/x', undefined],
    ['https://login.tailscale.co/a/x', undefined],
    ['https://xlogin.tailscale.com/a/x', undefined],
    ['https://login.tailsсale.com/a/x', undefined],
    ['https://login.tailscale.com\\@evil.example/', undefined],
    [`https://login.tailscale.com/${'a'.repeat(100_000)}`, undefined],
    ['x'.repeat(100_000) + URL_A, undefined],
    // check 모드의 모양이 아닌 경로(기기 추가 등)는 열지 않는다
    ['https://login.tailscale.com/admin/machines/new', undefined],
    ['https://login.tailscale.com/a/', undefined],
    ['https://login.tailscale.com/a/x/y', undefined],
    ['https://login.tailscale.com/a/x?next=y', undefined],
    ['https://login.tailscale.com/a/x#y', undefined],
    ['https://login.tailscale.com/a/../admin', undefined],
    ['', undefined]
  ] as [string, string | undefined][]) {
    assert.equal(loginUrlIn(banner), expected, JSON.stringify(banner.slice(0, 80)))
  }
})

/** 배너를 보내고 ms 뒤에 then */
const asks = (text: string, ms: number, then: 'accept' | 'close' | 'deny' | 'never'): Policy => ({
  onNone: (context, connection) => {
    sendBanner(connection, text)
    if (then !== 'never') {
      setTimeout(() => {
        if (then === 'accept') context.accept()
        else if (then === 'deny') context.reject([], true)
        else (connection as unknown as { _sock: { destroy(): void } })._sock.destroy()
      }, ms).unref()
    }
    return true
  }
})

async function quiet(t: TestContext, server: { sockets: Set<unknown> }): Promise<void> {
  await until(() => server.sockets.size === 0, `${t.name}: 서버에 남은 연결`)
}

test('Tailscale SSH: 아무것도 주지 않고 로그인', async (t) => {
  const server = await loginServer(t, HOST, { none: true })
  const vault = secrets({})
  const check = await begin(server.port, HOST, tailscale, { secrets: vault.source }).done
  assert.deepEqual([states(check), authStep(check).detail, vault.asked], [LOGGED, LOGGED_IN.tailscale, []])
  await quiet(t, server)
})

test('브라우저 확인은 시간 제한 없이 기다리고, 주소만 싣는다', async (t) => {
  const server = await loginServer(t, HOST, asks(BANNER, 1800, 'accept'))
  const run = begin(server.port, HOST, tailscale, { timeoutSec: 1 })
  const check = await run.done
  assert.deepEqual([states(check), authStep(check).detail, authStep(check).loginUrl], [LOGGED, LOGGED_IN.tailscale, undefined])
  const waiting = run.seen.find((c) => authStep(c).loginUrl)!
  assert.deepEqual([authStep(waiting).state, authStep(waiting).loginUrl, authStep(waiting).detail], ['running', URL_A, '브라우저에서 로그인해 주세요'])
  assert.doesNotMatch(JSON.stringify(run.seen), /SERVER-SECRET|additional check/)
  await quiet(t, server)
})

test('기다리는 중에 취소, 서버가 끊음, 거절', async (t) => {
  const never = await loginServer(t, HOST, asks(BANNER, 0, 'never'))
  const run = begin(never.port, HOST, tailscale, { timeoutSec: 1 })
  await sleep(1300)
  run.cancel()
  const cancelled = await run.done
  assert.deepEqual([cancelled.result, authStep(cancelled).loginUrl], ['cancelled', undefined])
  await quiet(t, never)
  assert.equal(handles(), 0)

  const closing = await loginServer(t, HOST, asks(BANNER, 300, 'close'))
  const closed = await begin(closing.port, HOST, tailscale).done
  assert.deepEqual([states(closed), authStep(closed).detail, authStep(closed).loginUrl], [DENIED, '로그인하는 동안 서버가 연결을 끊었어요', undefined])

  const denying = await loginServer(t, HOST, asks('tailnet policy does not permit you', 50, 'deny'))
  const denied = await begin(denying.port, HOST, tailscale).done
  assert.equal(authStep(denied).detail, 'Tailscale SSH로 로그인하지 못했어요')
  await quiet(t, closing)
  await quiet(t, denying)
})

test('Tailscale이 아닌 대상의 배너, 다른 주소의 배너로는 기다리지 않는다', async (t) => {
  for (const [auth, banner] of [
    [{ kind: 'password', saved: false }, BANNER],
    [tailscale, 'visit https://login.tailscale.com.evil.example/a/x']
  ] as const) {
    const server = await loginServer(t, HOST, asks(banner, 0, 'never'))
    const run = begin(server.port, HOST, auth, { timeoutSec: 1 })
    const check = await run.done
    assert.deepEqual([states(check), authStep(check).detail], [DENIED, '1초 안에 로그인이 끝나지 않았어요'])
    assert.ok(run.seen.every((c) => !authStep(c).loginUrl))
    await quiet(t, server)
  }
})

test('Tailscale SSH가 아닌 서버', async (t) => {
  const server = await loginServer(t, HOST, { methods: ['publickey'] })
  const check = await begin(server.port, HOST, tailscale).done
  assert.equal(authStep(check).detail, '이 서버에서 Tailscale SSH가 켜져 있지 않아요')
  assert.deepEqual(server.methods(), ['none'])
})

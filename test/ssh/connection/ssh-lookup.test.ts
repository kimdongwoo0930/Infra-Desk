// 주소 찾기와 실패한 이유의 글. 느림과 DNS 문제는 lookup을 바꿔 끼워서 만든다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveHost, type Lookup } from '../../../src/main/ssh/connection/lookup'
import { addressKind, dnsFailure, portFailure } from '../../../src/main/ssh/check/reasons'
import { after, errorOf, live, v4, v6 } from '../../helpers/net'

test('IP는 찾지 않고 그대로, 이름은 찾은 주소를 모두 돌려준다', async () => {
  const never: Lookup = () => assert.fail('IP는 찾지 않는다')
  for (const [host, address, family] of [['127.0.0.1', '127.0.0.1', 4], ['::1', '::1', 6], ['[::1]', '::1', 6]] as const) {
    const result = await resolveHost(host, { signal: live(), seconds: 10, lookup: never })
    assert.deepEqual(result, { ok: true, addresses: [{ address, family }], detail: `${address} · 바로 찾음` })
  }
  const two: Lookup = async () => [v6('::1'), v4('127.0.0.1'), v4('127.0.0.1')]
  const found = await resolveHost('box.local', { signal: live(), seconds: 10, lookup: two })
  assert.deepEqual(found, { ok: true, addresses: [v6('::1'), v4('127.0.0.1')], detail: '::1 외 1개 · 이름으로 찾음' })
  // 이 컴퓨터의 진짜 이름 찾기
  const real = await resolveHost('localhost', { signal: live(), seconds: 10 })
  assert.ok(real.ok && real.addresses.some((a) => a.address === '127.0.0.1' || a.address === '::1'))
})

test('주소를 못 찾는 이유와 글', async () => {
  const reason = async (lookup: Lookup, signal = live(), host = 'box.example.com') => {
    const result = await resolveHost(host, { signal, seconds: 7, lookup })
    assert.ok(!result.ok)
    return [result.reason, result.detail]
  }
  const failing = (code: string): Lookup => async () => Promise.reject(errorOf(code))
  assert.deepEqual(await reason(failing('ENOTFOUND')), ['not-found', '주소를 찾을 수 없어요'])
  assert.deepEqual(await reason(async () => []), ['not-found', '주소를 찾을 수 없어요'])
  assert.deepEqual(await reason(failing('EAI_AGAIN')), ['dns-unavailable', '이 컴퓨터에서 이름 찾기가 되지 않아요'])
  assert.deepEqual(await reason(failing('EBADNAME')), ['unknown', '주소를 찾다가 문제가 생겼어요'])
  assert.deepEqual(await reason(failing('ENOTFOUND'), live(), '-oProxyCommand=x'), [
    'invalid',
    '-로 시작하는 주소나 사용자로는 연결하지 않아요'
  ])
  // 답이 늦게 오면 버린다
  const late: Lookup = () => sleep(100, [v4('127.0.0.1')])
  assert.deepEqual(await reason(late, after(10)), ['timeout', '7초 동안 주소를 찾지 못했어요'])
  assert.deepEqual(await reason(late, after(10, new DOMException('', 'AbortError'))), ['cancelled', '취소했어요'])
  await sleep(120)
  assert.match(dnsFailure('ENOTFOUND', 'box.tail1.ts.net', 1).hints.join(), /Tailscale/)
  assert.match(dnsFailure('ENOTFOUND', 'box.local', 1).hints.join(), /같은 네트워크/)
  assert.match(dnsFailure('ENOTFOUND', 'box.example.com', 1).hints.join(), /인터넷/)
})

test('주소의 종류와 그에 맞는 안내', () => {
  const kinds = (host: string, list: string[]) => list.map((ip) => addressKind(host, ip))
  assert.deepEqual(kinds('h', ['127.0.0.1', '::1']), ['local', 'local'])
  assert.deepEqual(kinds('h', ['10.0.0.2', '172.16.0.1', '172.31.9.9', '192.168.0.10', '169.254.1.1', 'fe80::1%en0', 'fd00::1']), Array(7).fill('lan'))
  assert.deepEqual(kinds('h', ['100.64.0.1', '100.127.0.1', 'fd7a:115c:a1e0::1']), Array(3).fill('tailscale'))
  assert.deepEqual(kinds('h', ['100.63.0.1', '100.128.0.1', '172.32.0.1', '8.8.8.8', '2001:db8::1']), Array(5).fill('public'))
  assert.equal(addressKind('box.tail1.ts.net', '127.0.0.1'), 'tailscale')

  const port = (code: string, address: string, os: 'mac' | 'windows' = 'mac') =>
    portFailure(code, { host: address, address, port: 2222, seconds: 10, os })
  assert.deepEqual(
    ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'].map((code) => port(code, '8.8.8.8').reason),
    ['refused', 'timeout', 'unreachable', 'unreachable', 'unknown']
  )
  assert.equal(port('ETIMEDOUT', '8.8.8.8').detail, '2222번 포트에 연결할 수 없어요 · 10초 동안 응답이 없었어요')
  assert.match(port('ETIMEDOUT', '8.8.8.8').hints.join(), /OCI라면/)
  for (const address of ['192.168.0.10', '100.64.0.1', '127.0.0.1']) {
    for (const code of ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH']) {
      assert.doesNotMatch(port(code, address).hints.join(), /OCI/, `${code} ${address}`)
    }
  }
  // 로컬 네트워크 권한은 macOS의 집 안 주소가 EHOSTUNREACH일 때만
  assert.match(port('EHOSTUNREACH', '192.168.0.10').hints[0]!, /로컬 네트워크.*일 수 있어요|일 수 있어요.*로컬 네트워크/)
  for (const other of [port('EHOSTUNREACH', '192.168.0.10', 'windows'), port('ENETUNREACH', '192.168.0.10'), port('EHOSTUNREACH', '8.8.8.8')]) {
    assert.doesNotMatch(other.hints.join(), /로컬 네트워크/)
  }
  assert.doesNotMatch(JSON.stringify(port('EPIPE', '8.8.8.8')), /EPIPE/)
})

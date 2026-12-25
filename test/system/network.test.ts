// 네트워크가 바뀌었는지 보는 판정
import assert from 'node:assert/strict'
import type { NetworkInterfaceInfo } from 'node:os'
import { test } from 'node:test'
import { addressKey, hasTailscale } from '../../src/main/system/network'

const at = (address: string, internal = false): NetworkInterfaceInfo =>
  ({ address, family: address.includes(':') ? 'IPv6' : 'IPv4', internal }) as NetworkInterfaceInfo

test('IPv6 임시 주소, 링크 로컬, 안쪽 주소, 순서가 달라진 것은 같은 네트워크다', () => {
  const before = addressKey({ lo0: [at('127.0.0.1', true)], en0: [at('192.168.0.5'), at('2001:db8:1:2:aaaa:bbbb:cccc:dddd')] })
  const after = addressKey({
    en0: [at('2001:db8:1:2::9'), at('192.168.0.5'), at('fe80::1234'), at('2001:db8:1:2:1:2:3:4')],
    awdl0: [at('169.254.3.4'), at('fe80::abcd')]
  })
  assert.equal(after, before)
})

test('IPv4가 달라지거나, IPv6 앞 64비트가 달라지거나, Tailscale이 켜지면 다르다', () => {
  const home = addressKey({ en0: [at('192.168.0.5'), at('2001:db8:1:2::1')] })
  assert.notEqual(addressKey({ en0: [at('10.0.0.7'), at('2001:db8:1:2::1')] }), home)
  assert.notEqual(addressKey({ en0: [at('192.168.0.5'), at('2001:db8:1:3::1')] }), home)
  assert.notEqual(addressKey({ en0: [at('192.168.0.5'), at('2001:db8:1:2::1')], utun4: [at('100.101.1.2')] }), home)
})

test('Tailscale 주소를 가진 인터페이스가 있으면 켜진 것', () => {
  assert.equal(hasTailscale({ utun8: [at('fe80::1'), at('100.101.1.2')] }), true)
  assert.equal(hasTailscale({ utun8: [at('fd7a:115c:a1e0::ab01:1')] }), true)
  assert.equal(hasTailscale({ en0: [at('192.168.0.5'), at('100.200.1.1'), at('fd00::1')], lo0: [at('100.64.0.1', true)] }), false)
  assert.equal(hasTailscale({}), false)
})

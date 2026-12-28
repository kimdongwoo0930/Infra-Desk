// 보안에 걸린 설정값. config를 느슨하게 바꾸면 여기서 걸린다. 기대값은 config에서 가져오지 않고 직접 적는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cspNonceBytes } from '../../src/main/config/app'
import { kdfRoundsMax, keyFileMaxBytes } from '../../src/main/config/keys'
import * as ssh from '../../src/main/config/ssh'

test('보안값: 받는 호스트 키 방식, 키 교환 방식, 압축, RSA 최소 길이', () => {
  assert.deepEqual(
    [...ssh.hostKeyAlgorithms],
    ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256']
  )
  assert.deepEqual(
    [...ssh.kexAlgorithms],
    ['curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521']
  )
  assert.deepEqual([...ssh.sshCompression], ['none'])
  assert.equal(ssh.rsaHostKeyMinBits, 1024)
})

test('보안값: 열어도 되는 로그인 주소의 모양', () => {
  assert.equal(ssh.tailscaleLoginOrigin, 'https://login.tailscale.com')
  assert.deepEqual([ssh.tailscaleLoginPath.source, ssh.tailscaleLoginPath.flags], ['^\\/a\\/[A-Za-z0-9]+$', ''])
})

test('보안값: 키 파일 크기, 키를 푸는 횟수, CSP nonce', () => {
  assert.equal(keyFileMaxBytes, 131072)
  assert.equal(kdfRoundsMax, 500)
  assert.equal(cspNonceBytes, 16)
})

test('보안값: 서버에 보내지 못하고 쌓이는 것의 상한', () => {
  assert.equal(ssh.unsentMaxBytes, 8388608)
})

test('보안값: 서버가 알리는 채널 묶음 크기의 하한', () => {
  assert.equal(ssh.channelPacketMinBytes, 1024)
})

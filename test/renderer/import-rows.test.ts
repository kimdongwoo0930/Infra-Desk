// 가져올 목록의 "이미 추가됨"과 저장할 이름, ssh-agent를 적는 이름
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { importRows } from '../../src/renderer/src/features/add-server/importRows'
import type { ImportHost } from '../../src/shared/models/importFrom'
import { agentLabel, isOnePassword } from '../../src/shared/rules/agentName'

const host = (alias: string, address = '10.0.0.1', more: Partial<ImportHost> = {}): ImportHost => ({
  alias,
  host: address,
  port: 22,
  user: 'me',
  auth: { kind: 'password' },
  keyMissing: false,
  ...more
})
const saved = (name: string, address = '10.0.0.9', port = 22, user = 'me') => ({ name, host: address, port, user })

test('주소(대소문자 무시)·포트·사용자가 모두 같을 때만 이미 추가됨', () => {
  const servers = [saved('web', 'Box.Example')]
  const states = [
    host('a', 'box.example'),
    host('b', 'box.example', { port: 2222 }),
    host('c', 'box.example', { user: 'root' }),
    host('web', 'other.example'),
    host('d', 'box.example', { blocked: { reason: 'jump', message: '' } })
  ]
  assert.deepEqual(importRows(states, servers).map((r) => r.state), ['added', 'addable', 'addable', 'addable', 'blocked'])
})

test('이름이 겹치면 번호를 붙인다. 있는 서버와도 함께 가져오는 것끼리도', () => {
  const rows = importRows([host('oci'), host('OCI', '10.0.0.2'), host('oci 2', '10.0.0.3')], [saved('Oci')])
  assert.deepEqual(rows.map((r) => r.name), ['oci 2', 'OCI 3', 'oci 2 2'])
})

test('64자를 넘으면 잘라서 번호를 붙이고, 자른 것이 겹치는지 다시 본다', () => {
  const long = 'x'.repeat(70)
  const rows = importRows([host(long), host(`${long}y`, '10.0.0.2')], [saved('x'.repeat(64)), saved(`${'x'.repeat(62)} 2`)])
  assert.deepEqual(rows.map((r) => r.name), [`${'x'.repeat(62)} 3`, `${'x'.repeat(62)} 4`])
  assert.ok(importRows([host('a'.repeat(63) + '😀')], [])[0]!.name.length === 63)
})

test('1Password는 소켓 경로로 알고, 고른 키는 이름을 적는다', () => {
  const socket = '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock'
  assert.deepEqual([isOnePassword(socket), isOnePassword('~/.1Password/agent.sock'), isOnePassword('/tmp/a.sock')], [true, true, false])
  assert.equal(agentLabel({ identityAgent: socket, publicKey: '~/.ssh/oci.pub' }), 'ssh-agent · 1Password · oci')
  assert.equal(agentLabel({ identityAgent: '/tmp/a.sock' }), 'ssh-agent · /tmp/a.sock')
  assert.equal(agentLabel({}), 'ssh-agent')
})

// 설정이 좁힌 것이 넓어지지 않게: IdentitiesOnly, 못 읽은 키 줄, 따옴표로 감싼 키워드, 긴 값
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { expandTokens } from '../../src/main/importFrom/sshConfig/expand'
import { parseConfig } from '../../src/main/importFrom/sshConfig/lines'
import { readSshConfig } from '../../src/main/importFrom/sshConfig/read'
import type { ImportHost, SshConfigList } from '../../src/shared/models/importFrom'
import { tempDir } from '../helpers/temp'

const skip = process.platform === 'win32'

async function read(config: string, keys: string[] = []): Promise<SshConfigList & { home: string }> {
  const home = tempDir()
  mkdirSync(join(home, '.ssh'), { mode: 0o700 })
  for (const name of keys) writeFileSync(join(home, '.ssh', name), 'x', { mode: 0o600 })
  writeFileSync(join(home, '.ssh', 'config'), config, { mode: 0o600 })
  const result = await readSshConfig({ home, env: {}, localUser: 'me' })
  assert.ok(result.ok, JSON.stringify(result))
  return { ...result.value, home }
}

const shape = (h: ImportHost) => [h.alias, h.auth.kind === 'agent' ? (h.auth.publicKey ?? '모든 키') : h.auth.kind === 'key' ? h.auth.path : '비밀번호', h.blocked?.reason]

test('IdentitiesOnly yes는 어떤 길로도 agent의 모든 키가 되지 않는다', { skip }, async () => {
  const only = ['Host a', '  HostName 1.1.1.1', '  IdentitiesOnly yes']
  const config = (...more: string[]) => [...only, ...more].join('\n')
  const first = async (text: string, keys: string[] = []) => shape((await read(text, keys)).hosts[0]!)

  for (const agent of [[], ['  IdentityAgent ~/a.sock']]) {
    assert.deepEqual(await first(config(...agent), ['id_ed25519', 'id_ed25519.pub']), ['a', '~/.ssh/id_ed25519', undefined])
    assert.deepEqual(await first(config(...agent), ['id_rsa.pub']), ['a', '~/.ssh/id_rsa.pub', undefined])
    assert.deepEqual(await first(config(...agent)), ['a', '', 'invalid'])
    assert.deepEqual(await first(config('  IdentityFile none', ...agent), ['id_ed25519']), ['a', '', 'invalid'])
  }
  assert.match((await read(config())).hosts[0]!.blocked!.message, /IdentityFile을 적어 주세요/)
  assert.deepEqual(await first(config('  IdentityFile ~/.ssh/gone', '  IdentityAgent ~/a.sock')), ['a', '~/.ssh/gone', undefined])
  assert.deepEqual(await first(config('  IdentityFile ~/.ssh/w.pub', '  IdentityAgent none'), ['id_ed25519']), ['a', '~/.ssh/w.pub', undefined])
})

test('어느 키를 쓸지 정하는 줄을 못 읽었으면 추가할 수 없다. 다른 서버의 것은 상관없다', { skip }, async () => {
  for (const line of ['IdentityFile "~/.ssh/work', 'IdentityAgent "~/a.sock', 'IdentitiesOnly', `IdentityAgent ~/${'a'.repeat(5000)}`]) {
    const { hosts } = await read(`Host a\n  HostName 1.1.1.1\n  ${line}\nHost b\n  HostName 1.1.1.2\n`, ['id_ed25519'])
    assert.deepEqual(hosts.map((h) => h.blocked?.reason), ['invalid', undefined], line.slice(0, 40))
  }
})

test('따옴표로 감싼 키워드는 읽고, 무엇인지 모르는 줄부터는 앞 서버에 붙이지 않는다', { skip }, async () => {
  const quoted = await read('Host prod\n  HostName 10.0.0.1\n"Host" dev\n  User root\n  "Port"=2222\n')
  assert.deepEqual(quoted.hosts.map((h) => [h.alias, h.user, h.port]), [['prod', 'me', 22], ['dev', 'root', 2222]])
  for (const line of ['Host\u00a0dev', '"Host dev', '=x']) {
    const { hosts, droppedLines } = await read(`Host prod\n  HostName 10.0.0.1\n${line}\n  User root\n  Port 2222\n`)
    assert.deepEqual(hosts.map((h) => [h.alias, h.user, h.port]), [['prod', 'me', 22]], line)
    assert.equal(droppedLines, 1, line)
  }
  assert.deepEqual(parseConfig('ServerAliveInterval 60').lines, [{ keyword: 'serveraliveinterval', args: ['60'] }])
})

test('긴 값과 펼치면 커지는 값은 만들기 전에 멈추고, 3초 상한 안에 끝난다', { skip }, async () => {
  const from = performance.now()
  assert.equal(expandTokens('%h'.repeat(250_000), { h: 'b'.repeat(4000) }), null)
  const long = 'a'.repeat(64_000)
  await read(`Host a\n  User ${long}${long}\nMatch user *${long}b\n  Port 1\n`)
  await read(Array.from({ length: 200 }, (_, i) => `Host ${'c'.repeat(250)}${i}\n`).join('') + `Host *\n  HostName ${'%h'.repeat(200_000)}\n`)
  await read(`Host a\n  HostName ${'b'.repeat(4000)}\n  Include ${'%h'.repeat(2000)}\n`)
  const many = await read(Array.from({ length: 200 }, (_, i) => `Host ${'a'.repeat(250)}${i}\n`).join('') + `Host ${('*' + 'a'.repeat(126) + 'b ').repeat(7400)}\n  Port 1\n`)
  assert.equal(many.timedOut, true)
  assert.ok(performance.now() - from < 20_000, `${Math.round(performance.now() - from)}ms`)
})

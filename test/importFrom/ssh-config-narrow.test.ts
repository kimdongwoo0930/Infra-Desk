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
    assert.equal(hosts[0]!.blocked?.reason, 'invalid', line)
  }
  assert.deepEqual(parseConfig('ServerAliveInterval 60').lines, [{ keyword: 'serveraliveinterval', args: ['60'] }])
})

// 아래의 "ssh -G"는 OpenSSH로 같은 설정을 풀어 본 결과를 적은 것이다 (`ssh -G -F <파일> a`, 접속하지 않는다).
// Bad configuration option이면 OpenSSH는 그 파일을 아예 쓰지 않는다
const BAD_LINE = '읽지 못한 줄이 있어요. config의 그 줄을 고쳐 주세요'
const blockedOf = async (lines: string[]) => (await read(lines.join('\n'))).hosts.map((h) => [h.alias, h.blocked?.reason, h.blocked?.message])
const bad = (alias: string) => [alias, 'invalid', BAD_LINE]
const fine = (alias: string) => [alias, undefined, undefined]

test('모르는 줄이 있는 블록의 서버는 추가할 수 없다. 뒤의 ProxyJump가 빠진 채 바로 접속하지 않는다', { skip }, async () => {
  const after = ['  ProxyJump b', '  IdentitiesOnly yes', '  IdentityFile ~/.ssh/work']
  const b = ['Host b', '  HostName 10.0.0.2']
  // ssh -G: Bad configuration option: foo-bar
  assert.deepEqual(await blockedOf(['Host a', '  HostName 10.0.0.1', '  Foo-Bar 1', ...after, ...b]), [bad('a'), fine('b')])
  // ssh -G: Bad configuration option. 들여쓰기가 NBSP
  assert.deepEqual(await blockedOf(['Host a', '  HostName 10.0.0.1', '\u00a0\u00a0ProxyJump b', ...b]), [bad('a'), fine('b')])
  // ssh -G: Bad configuration option. 블록 밖의 줄은 모든 서버의 것
  assert.deepEqual(await blockedOf(['Foo-Bar 1', 'IdentitiesOnly yes', 'Host a', ...b]), [bad('a'), bad('b')])
})

test('IgnoreUnknown에 맞는 줄은 그 줄만 건너뛴다. 앞에 나온 것만, 맞는 블록의 첫 값만', { skip }, async () => {
  const host = ['Host a', '  HostName 10.0.0.1']
  const rest = ['  Foo-Bar 1', '  ProxyJump b']
  const jump = [['a', 'jump', '다른 서버를 거쳐 접속하는 서버예요']]
  // ssh -G: hostname 10.0.0.1, proxyjump b
  assert.deepEqual(await blockedOf(['IgnoreUnknown Foo-Bar', ...host, ...rest]), jump)
  // ssh -G: proxyjump b. 큰 글자와 `*`
  assert.deepEqual(await blockedOf(['IgnoreUnknown x,FOO-*', ...host, ...rest]), jump)
  // ssh -G: Bad configuration option. 그 줄보다 뒤에 적었다
  assert.deepEqual(await blockedOf([...host, '  Foo-Bar 1', '  IgnoreUnknown Foo-Bar']), [bad('a')])
  // ssh -G: Bad configuration option. 맞지 않는 블록의 것
  assert.deepEqual(await blockedOf(['Host zzz', '  IgnoreUnknown Foo-Bar', ...host, '  Foo-Bar 1']), [fine('zzz'), bad('a')])
  // ssh -G: Bad configuration option. 먼저 나온 값이 이긴다
  assert.deepEqual(await blockedOf(['IgnoreUnknown Nope', 'IgnoreUnknown Foo-Bar', ...host, '  Foo-Bar 1']), [bad('a')])
  // ssh -G: Bad configuration option. `!무늬`에 맞으면 건너뛰지 않는다
  assert.deepEqual(await blockedOf(['IgnoreUnknown !foo-bar,foo-*', ...host, '  Foo-Bar 1']), [bad('a')])
})

test('깨진 Host·Match 줄은 어느 블록의 시작인지 몰라, 그 설정을 읽는 모든 서버를 막는다', { skip }, async () => {
  const unknownBlock = (alias: string) => [alias, 'invalid', 'config에 읽지 못한 Host·Match 줄이 있어요. 그 줄을 고쳐 주세요']
  const before = ['Host a', '  HostName 10.0.0.1', 'Host b', '  HostName 10.0.0.2']
  // ssh -G: Bad configuration option. 뒤의 ProxyJump는 모든 서버의 것이었을 수 있다
  for (const line of ['Host\u00a0*', 'Match\u00a0all', '\u00a0Host *', '"Host *']) {
    const found = await blockedOf([...before, line, '  ProxyJump c'])
    assert.deepEqual(found, [unknownBlock('a'), unknownBlock('b')], line)
  }
  // ssh -G: Bad configuration option. Include한 파일 안에 있어도 같다
  const inside = async (include: string[]) => {
    const home = tempDir()
    mkdirSync(join(home, '.ssh'), { mode: 0o700 })
    writeFileSync(join(home, '.ssh', 'x.conf'), 'Host\u00a0*\n  ProxyJump c\n', { mode: 0o600 })
    writeFileSync(join(home, '.ssh', 'config'), [...include, ...before].join('\n'), { mode: 0o600 })
    const result = await readSshConfig({ home, env: {}, localUser: 'me' })
    assert.ok(result.ok)
    return result.value.hosts.map((h) => [h.alias, h.blocked?.reason, h.blocked?.message])
  }
  assert.deepEqual(await inside(['Include x.conf']), [unknownBlock('a'), unknownBlock('b')])
  // 맞지 않는 블록 안의 Include는 켜지지 않는다
  assert.deepEqual(await inside(['Host zzz', '  Include x.conf']), [unknownBlock('zzz'), fine('a'), fine('b')])
  // ssh -G: 건너뛴다
  assert.deepEqual(await blockedOf(['IgnoreUnknown host*', ...before, 'Host\u00a0*']), [fine('a'), fine('b')])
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

test('따옴표가 안 닫히거나 값이 없는 Host·Match, host·match로 시작하는 모르는 키워드도 깨진 블록 줄이다', { skip }, async () => {
  const unknownBlock = (alias: string) => [alias, 'invalid', 'config에 읽지 못한 Host·Match 줄이 있어요. 그 줄을 고쳐 주세요']
  const before = ['Host a', '  HostName 10.0.0.1', 'Host b', '  HostName 10.0.0.2']
  // ssh -G: invalid quotes / no argument after keyword / keyword host empty argument / Bad configuration option
  for (const line of ['Host "*', 'Match host "10.0.0.1', 'Host', 'Host=', 'Match', 'Host ""', 'Hosts b', 'Matching all', 'Hostbasedfoo 1']) {
    const found = await blockedOf([...before, line, '  ProxyJump c'])
    assert.deepEqual(found, [unknownBlock('a'), unknownBlock('b')], line)
  }
  // ssh -G: 받는다
  for (const line of ['HostKeyAlias z', 'HostKeyAlgorithms +ssh-rsa', 'HostbasedAuthentication no', 'HostbasedAcceptedAlgorithms +ssh-rsa', 'HostbasedKeyTypes +ssh-rsa']) {
    assert.deepEqual(await blockedOf([...before, `  ${line}`]), [fine('a'), fine('b')], line)
  }
  // ssh -G: 받는다. 아무것도 맞지 않는 블록이다
  assert.deepEqual(await blockedOf([...before, 'Host # c', '  ProxyJump c']), [fine('a'), fine('b')])
  // ssh -G: hostname 10.0.0.1. 그 줄만 건너뛰어 뒤의 줄은 그 블록의 것
  assert.deepEqual(await blockedOf(['IgnoreUnknown Hosts', 'Host a', '  HostName 10.0.0.1', '  Hosts b', '  ProxyJump c']), [['a', 'jump', '다른 서버를 거쳐 접속하는 서버예요']])
})

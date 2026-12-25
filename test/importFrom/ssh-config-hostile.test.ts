// 남이 만든 설정: 앱을 멈추게 하는 입력, 다른 서버의 설정이 섞이는 줄, 다른 키로 넓어지는 모양, 이름을 속이는 글자
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createOffered } from '../../src/main/importFrom/offered'
import { expandTokens } from '../../src/main/importFrom/sshConfig/expand'
import { globPaths } from '../../src/main/importFrom/sshConfig/files'
import { forScreen } from '../../src/main/importFrom/sshConfig/forScreen'
import { parseConfig } from '../../src/main/importFrom/sshConfig/lines'
import { matchName } from '../../src/main/importFrom/sshConfig/match'
import { readSshConfig, type ReadOptions } from '../../src/main/importFrom/sshConfig/read'
import type { ImportHost, SshConfigList } from '../../src/shared/models/importFrom'
import { tempDir } from '../helpers/temp'

const skip = process.platform === 'win32'

function home(files: Record<string, string>): string {
  const dir = tempDir()
  mkdirSync(join(dir, '.ssh'), { mode: 0o700 })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, '.ssh', name), text, { mode: 0o600 })
  return dir
}

async function list(files: Record<string, string>, more: Partial<ReadOptions> = {}, dir = home(files)): Promise<SshConfigList> {
  const result = await readSshConfig({ home: dir, env: {}, localUser: 'me', ...more })
  assert.ok(result.ok, JSON.stringify(result))
  return result.value
}

/** 고치기 전에는 몇 초에서 몇 분이 걸렸다. 바쁜 컴퓨터에서도 틀리지 않게 넉넉히 */
function quick(label: string, work: () => unknown): void {
  const from = performance.now()
  work()
  const ms = performance.now() - from
  assert.ok(ms < 5_000, `${label}: ${Math.round(ms)}ms`)
}

const BIG = 1_000_000

test('오래 되돌아가던 입력들을 1MiB 가까이 키워도 바로 끝난다', () => {
  const spaces = ' '.repeat(BIG)
  quick('빈칸 + U+2028', () => parseConfig(`a${spaces}\u2028`))
  quick('값 끝의 빈칸', () => parseConfig(`Host a${spaces}b`))
  quick('줄 가운데 CR', () => parseConfig(`Host${spaces}\rx`))
  quick('${ 되풀이', () => expandTokens('${'.repeat(BIG / 2), {}, {}))
  const stars = home({ 'known_hosts.old.backup': '' })
  quick('별과 [x]', () => globPaths(join(stars, '.ssh', `${'*'.repeat(1000)}[x]`)))
  quick('[ 되풀이', () => matchName('a'.repeat(255), '['.repeat(BIG) + ']'))
  assert.deepEqual(
    [matchName('web-1', 'web-[0-9]'), matchName('web-a', 'web-[!0-9]'), matchName('web-a', 'web-[0-9]'), matchName('a[b', 'a[b'), matchName('config', '*[g]')],
    [true, true, false, true, true]
  )
})

// 컴퓨터가 바빠도 같게, 시간 대신 부를 때마다 1씩 가는 시계를 준다
test('시간이 넘으면 거기까지만 보여주고 알린다. 다 못 읽은 서버는 빼고, 그동안 다른 일에 차례를 준다', { skip }, async () => {
  const files = { config: Array.from({ length: 300 }, (_, i) => `Host h${i}\n`).join('') + 'Host *\n' + 'Include b\n'.repeat(256), b: 'User x\n'.repeat(50) }
  const counter = (): (() => number) => {
    let t = 0
    return () => t++
  }
  let turns = 0
  let done = false
  const beat = (): void => {
    turns++
    if (!done) setImmediate(beat)
  }
  setImmediate(beat)
  const result = await list(files, { budgetMs: 20_000, now: counter() })
  done = true
  assert.equal(result.timedOut, true)
  assert.ok(result.hosts.length > 0 && result.hosts.length < 300 && result.hosts.every((h) => h.user === 'x'), String(result.hosts.length))
  assert.ok(turns > 100, String(turns))
  // Include를 펼치다 넘어도 같다
  const globs = await list({ config: 'Host a\n' + Array.from({ length: 500 }, (_, i) => `Include /*/*/x${i}\n`).join('') }, { budgetMs: 200, now: counter() })
  assert.equal(globs.timedOut, true)
})

test('긴 Host 이름과 무늬는 빼고 센다. IdentityFile 3만 줄도 바로 끝난다', { skip }, async () => {
  const long = 'a'.repeat(100_000)
  const result = await list({ config: `Host ${long}\nHost *${long}b\n  User no\nHost ok\n` + Array.from({ length: 30_000 }, (_, i) => `IdentityFile k${i}\n`).join('') })
  assert.deepEqual([result.hosts.map((h) => `${h.user}@${h.alias}`), result.droppedLines, result.timedOut], [['me@ok'], 1, false])
})

test('못 읽은 Host·Match는 뒤의 설정이 앞 서버에 섞이지 않고, 못 읽은 Proxy는 거치는 것으로 본다', { skip }, async () => {
  const other = '\n  User root\n  Port 2222\n'
  for (const line of ['Host "dev', 'Host', 'Match host "x', 'Match']) {
    const result = await list({ config: `Host prod\n  HostName 10.0.0.1\n${line}${other}` })
    assert.deepEqual(result.hosts.map((h) => `${h.user}@${h.host}:${h.port}`), ['me@10.0.0.1:22'], line)
    assert.equal(result.droppedLines, 1, line)
  }
  for (const line of [`ProxyCommand sh -c 'nc %h %p`, 'ProxyJump "bastion', `ProxyCommand /opt/x --msg don't %h`, 'ProxyJump']) {
    const result = await list({ config: `Host inner\n  HostName 10.0.0.9\n  ${line}\n` })
    assert.equal(result.hosts[0]!.blocked?.reason, 'jump', line)
  }
})

test('HostName 줄을 못 읽은 서버는 Host 이름을 주소로 삼지 않고 추가할 수 없는 것으로 한다', { skip }, async () => {
  for (const line of ['HostName "10.0.0.9', 'HostName', `HostName ${'a'.repeat(5000)}`]) {
    const result = await list({ config: `Host inner\n  ${line}\n  User root\nHost other\n  HostName 10.0.0.2\n` })
    assert.deepEqual(result.hosts.map((h) => h.blocked?.reason), ['invalid', undefined], line.slice(0, 40))
    assert.match(result.hosts[0]!.blocked!.message, /^HostName 줄을 읽지 못했어요/)
  }
})

test('적은 키를 못 찾아도 다른 키로 넓히지 않는다', { skip }, async () => {
  const server = (name: string, ...lines: string[]) => [`Host ${name}`, ...lines].join('\n  ') + '\n'
  const dir = home({
    config:
      server('missing', 'IdentityFile ~/.ssh/work', 'IdentitiesOnly yes') +
      server('pubonly', 'IdentityFile ~/.ssh/other.pub', 'IdentitiesOnly yes') +
      server('off', 'IdentityFile ~/.ssh/other.pub', 'IdentityAgent none') +
      server('only-agent', 'IdentityFile ~/.ssh/work', 'IdentitiesOnly yes', 'IdentityAgent ~/a.sock') +
      server('only-picked', 'IdentityFile ~/.ssh/picked', 'IdentitiesOnly yes', 'IdentityAgent ~/a.sock') +
      server('all-agent', 'IdentityFile ~/.ssh/work', 'IdentityAgent ~/a.sock') +
      server('nothing'),
    id_ed25519: 'x',
    'picked.pub': 'x'
  })
  const { hosts } = await list({}, {}, dir)
  const brief = ({ alias, auth, keyMissing }: ImportHost) => [alias, auth, keyMissing]
  const sock = join(dir, 'a.sock')
  assert.deepEqual(hosts.map(brief), [
    ['missing', { kind: 'key', path: '~/.ssh/work' }, true],
    ['pubonly', { kind: 'agent', publicKey: '~/.ssh/other.pub' }, true],
    ['off', { kind: 'key', path: '~/.ssh/other.pub' }, true],
    ['only-agent', { kind: 'key', path: '~/.ssh/work' }, true],
    ['only-picked', { kind: 'agent', identityAgent: sock, publicKey: '~/.ssh/picked.pub' }, false],
    ['all-agent', { kind: 'agent', identityAgent: sock }, false],
    ['nothing', { kind: 'key', path: '~/.ssh/id_ed25519' }, false]
  ])
})

test('이름·사용자의 안 보이는 글자는 막는다. 경로 값은 그대로 두고 보이는 글만 뺀다', { skip }, async () => {
  const dir = home({
    config: 'Host ab\u202Etxt\n  HostName 10.0.0.1\nHost u\n  HostName 10.0.0.2\n  User ro\u202Eot\nHost p\n  HostName 10.0.0.3\n  IdentityFile ~/.ssh/k\u202Eyek\nMatch \u202Eexec x\n  User z\nInclude bad\u202Ename\n',
    'k\u202Eyek': 'x',
    'bad\u202Ename': 'x'
  })
  chmodSync(join(dir, '.ssh', 'bad\u202Ename'), 0o622)
  const screen = forScreen(await list({}, {}, dir))
  assert.deepEqual(screen.hosts.map((h) => h.blocked?.reason), ['invalid', 'invalid', undefined])
  const [, , keyed] = screen.hosts
  assert.deepEqual(keyed!.auth, { kind: 'key', path: '~/.ssh/k\u202Eyek' })
  const offered = createOffered()
  offered.remember(1, screen)
  assert.equal(offered.allows(1, { kind: 'key-path', path: '~/.ssh/k\u202Eyek' }), true)
  const shownTexts = JSON.stringify([screen.hosts.map((h) => [h.alias, h.user, h.host]), screen.skippedMatches, screen.unread])
  assert.ok(!shownTexts.includes('\u202E'), shownTexts)
  assert.equal(screen.unread.length, 1)
})

test('창을 닫은 뒤에 끝난 읽기는 적지 않는다', () => {
  const offered = createOffered()
  const found: SshConfigList = {
    hosts: [{ alias: 'a', host: 'a', port: 22, user: 'u', auth: { kind: 'key', path: '~/a' }, keyMissing: false }],
    skippedMatches: [],
    unread: [],
    unreadMore: 0,
    droppedLines: 0,
    truncated: false,
    timedOut: false
  }
  const late = offered.opener(1)
  offered.forget(1)
  late(found)
  assert.equal(offered.allows(1, { kind: 'key-path', path: '~/a' }), false)
  offered.opener(1)(found)
  assert.equal(offered.allows(1, { kind: 'key-path', path: '~/a' }), true)
})

// ~/.ssh/config 해석. 홈은 늘 임시 폴더다
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, posix as posixPaths } from 'node:path'
import { test } from 'node:test'
import { configFileMaxBytes, hostsMax } from '../../src/main/config/importFrom'
import { configPath, expandTokens } from '../../src/main/importFrom/sshConfig/expand'
import { fileReader } from '../../src/main/importFrom/sshConfig/files'
import { parseConfig } from '../../src/main/importFrom/sshConfig/lines'
import { toHost } from '../../src/main/importFrom/sshConfig/choose'
import { matchList, matchPattern } from '../../src/main/importFrom/sshConfig/match'
import { readSshConfig } from '../../src/main/importFrom/sshConfig/read'
import { resolve, type Resolved } from '../../src/main/importFrom/sshConfig/resolve'
import type { ImportHost, SshConfigList } from '../../src/shared/models/importFrom'
import { usePlatform } from '../../src/main/system/platform'
import { agentAt } from '../helpers/agent-path'
import { tempDir } from '../helpers/temp'

const posix = { skip: process.platform === 'win32' }

/** 임시 홈. 이름이 `/`로 시작하지 않으면 ~/.ssh 아래의 파일이다 */
function home(config: string | null, files: Record<string, string> = {}): string {
  const dir = tempDir()
  mkdirSync(join(dir, '.ssh'), { mode: 0o700 })
  const all = { ...(config !== null && { config }), ...files }
  for (const [name, text] of Object.entries(all)) {
    const path = join(dir, '.ssh', name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, { mode: 0o600 })
    chmodSync(path, 0o600)
  }
  return dir
}

async function list(dir: string, env: Record<string, string> = {}): Promise<SshConfigList> {
  const result = await readSshConfig({ home: dir, env, localUser: 'me', uid: process.getuid?.() })
  assert.ok(result.ok, JSON.stringify(result))
  return result.value
}

const one = async (config: string, files: Record<string, string> = {}, env: Record<string, string> = {}): Promise<ImportHost> =>
  (await list(home(config, files), env)).hosts[0]!

const brief = (hosts: ImportHost[]) => hosts.map((h) => `${h.alias} ${h.user}@${h.host}:${h.port}`)

test('낱말: 대소문자, =, 따옴표, 빈칸, #, CRLF, BOM, 역슬래시', () => {
  const text = '\uFEFF  HostName=a\r\nPORT = 22 # 주석\r\n\t"x"\n# Host no\nIdentityFile "~/내 키/id a"\nUser a#b\nUser \'q "w"\'\nProxyCommand ssh\\ x %h\nIdentityFile C:\\Users\\me\\k\nHost "닫지 않음\nPort\n'
  assert.deepEqual(parseConfig(text).lines, [
    { keyword: 'hostname', args: ['a'] },
    { keyword: 'port', args: ['22'] },
    { keyword: 'identityfile', args: ['~/내 키/id a'] },
    { keyword: 'user', args: ['a#b'] },
    { keyword: 'user', args: ['q "w"'] },
    { keyword: 'proxycommand', args: ['ssh x', '%h'] },
    { keyword: 'identityfile', args: ['C:\\Users\\me\\k'] },
    // 못 읽은 Host는 아무것도 맞지 않는 블록이 된다
    { keyword: 'host', args: [], broken: true }
  ])
})

test('무늬: * ? !', () => {
  const cases: [string, string, boolean][] = [
    ['web-1', 'web-*', true], ['web-1', 'web-?', true], ['web-12', 'web-?', false], ['a.b.c', '*.c', true], ['abc', '*', true], ['', '*', true], ['Web', 'web', false]
  ]
  for (const [value, pattern, expected] of cases) assert.equal(matchPattern(value, pattern), expected, `${value} ${pattern}`)
  assert.equal(matchList('web-db', ['web-*', '!*-db']), false)
  assert.equal(matchList('web-db', ['!*-db', '*']), false)
  assert.equal(matchList('web-1', ['!*-db', 'x', 'web-*']), true)
  assert.equal(matchList('web-1', ['!*-db']), false)
  const started = Date.now()
  assert.equal(matchPattern('a'.repeat(5000), `${'*a'.repeat(30)}*b`), false)
  assert.ok(Date.now() - started < 2000)
})

test('먼저 나온 값이 이긴다. Host *는 앞에 있든 뒤에 있든 순서대로', async () => {
  const after = await one('Host a\n  User first\n  User second\nHost *\n  User last\n  Port 2222')
  assert.deepEqual([after.user, after.port], ['first', 2222])
  const before = await one('Host *\n  User common\nHost a\n  User mine\n  HostName h')
  assert.deepEqual([before.user, before.host], ['common', 'h'])
  const top = await one('Port 2200\nHost a\n  Port 22')
  assert.deepEqual([top.port, top.user, top.host], [2200, 'me', 'a'])
})

test('이름 목록: 무늬 없는 이름을 적힌 순서로, 겹치면 처음, 한 줄의 같은 서버는 첫 이름만', async () => {
  const { hosts } = await list(home('Host b *.x !c a?\nHost mini 10.0.0.1\n  HostName 10.0.0.1\nHost one two\nHost b mini\nHost *'))
  assert.deepEqual(brief(hosts), ['b me@b:22', 'mini me@10.0.0.1:22', 'one me@one:22', 'two me@two:22'])
})

test('Match: all, host, originalhost, user, localuser와 부정', async () => {
  const agent = process.platform === 'win32' ? agentAt('x') : { written: '/tmp/x.sock', saved: '/tmp/x.sock' }
  const config = [
    'Host a', '  HostName real.example', '  User bob',
    'Match host *.example user bob', '  Port 2001',
    'Match originalhost a,zzz localuser me', '  PubkeyAuthentication yes', '  ProxyJump none',
    'Match !originalhost a', '  Port 9',
    'Match localuser other', '  HostName wrong',
    'Match all', `  IdentityAgent ${agent.written}`
  ].join('\n')
  const found = await one(config)
  assert.deepEqual([found.port, found.auth, found.blocked], [2001, { kind: 'agent', identityAgent: agent.saved }, undefined])
})

test('Match exec는 실행하지 않고 건너뛴 것을 남긴다. 모르는 조건도. 틀린 조건이 있으면 알릴 것도 없다', async () => {
  const mark = join(tempDir(), 'ran')
  const dir = home(
    [
      `Match exec "touch ${mark}"`, '  Port 1', `Match host a exec="touch ${mark}"`, '  Port 2',
      `Match !exec "touch ${mark}"`, '  Port 3', 'Match tagged x', '  Port 4', 'Match final all', '  Port 5',
      `Host a`, `  ProxyCommand touch ${mark}`, `  IdentityAgent none`, `Match originalhost nobody exec "touch ${mark}"`, '  Port 6'
    ].join('\n')
  )
  const result = await list(dir)
  assert.equal(result.hosts[0]!.port, 22)
  assert.deepEqual(result.skippedMatches.sort(), ['exec', 'final', 'tagged'])
  assert.equal(existsSync(mark), false)
  assert.deepEqual((await list(home('Match originalhost nobody exec x\nHost a'))).skippedMatches, [])
})

test('Include: ~, 상대 경로, 무늬, 여러 경로, 없는 파일, 블록 안의 것은 블록이 맞을 때만', async () => {
  const dir = home('Include conf.d/*.conf ~/.ssh/extra none-such\nHost a\n  Include in-a\nHost c\n  User cc', {
    'conf.d/2.conf': 'Host two\n  User u2',
    'conf.d/1.conf': 'Host one\n  User u1',
    'conf.d/.hidden.conf': 'Host hidden',
    extra: 'Host ex\n  Port 7',
    'in-a': 'Port 8\nHost c\n  Port 99\nHost inner\n  User nope\nMatch originalhost a\n  HostName from-include'
  })
  const { hosts, unread } = await list(dir)
  assert.deepEqual(unread, [])
  // c 블록의 Port는 'Host a' 안에서 Include한 것이라 c에는 켜지지 않는다
  assert.deepEqual(brief(hosts), ['one u1@one:22', 'two u2@two:22', 'ex me@ex:7', 'a me@from-include:8', 'c cc@c:22', 'inner me@inner:22'])
})

test('Include가 서로 불러도, 여러 번 불러도 멈춘다. 깊이는 16', async () => {
  const loop = await list(home('Include x\nHost a', { x: 'Include y y y', y: 'Include x x x config config\nHost b' }))
  assert.deepEqual(brief(loop.hosts), ['b me@b:22', 'a me@a:22'])
  const chain: Record<string, string> = {}
  for (let i = 1; i <= 20; i++) chain[`f${i}`] = `Host n${i}\nInclude f${i + 1}`
  const deep = await list(home('Include f1', chain))
  assert.equal(deep.hosts.length, 16)
})

test('표시: HostName의 %h %%, 경로의 %d %h %n %r %u %%와 ~, ${환경변수}', async () => {
  const dir = home('Host a\n  HostName %h.example\n  User bob\n  IdentityFile ~/.ssh/%n-%h-%r-%u-%%\n  IdentityAgent %d/${SOCK}', {
    'a-a.example-bob-me-%': 'key'
  })
  const found = (await list(dir, { SOCK: 's.sock' })).hosts[0]!
  assert.deepEqual([found.host, found.auth, found.keyMissing], ['a.example', { kind: 'key', path: '~/.ssh/a-a.example-bob-me-%' }, false])
  assert.equal(expandTokens('%d/x', { d: '/h' }), '/h/x')
  for (const bad of ['%x', '%', '${NONE}']) assert.equal(expandTokens(bad, { d: '/h' }, {}), null, bad)
  assert.equal((await one('Host a\n  HostName %p')).blocked?.reason, 'invalid')
  const missing = await one('Host a\n  IdentityFile ${NONE}/k')
  assert.deepEqual([missing.auth, missing.keyMissing], [{ kind: 'key', path: '${NONE}/k' }, true])
  // 못 쓰는 agent 값이면 기본 agent에게 대신 묻지 않는다
  assert.deepEqual((await one('Host a\n  IdentityAgent ${NONE}')).auth, { kind: 'password' })
})

test('인증 고르기', async () => {
  const files = { id_rsa: 'k', id_ed25519: 'k', work: 'k', 'work.pub': 'p', 'op.pub': 'p' }
  const auth = async (lines: string, more: Record<string, string> = files, env: Record<string, string> = {}) => {
    const dir = home(`Host a\n${lines}`, more)
    const found = (await list(dir, env)).hosts[0]!
    return [JSON.parse(JSON.stringify(found.auth).replaceAll(dir, '~')), found.keyMissing]
  }
  const key = (path: string, missing = false) => [{ kind: 'key', path }, missing]
  const agent = (more: object = {}, missing = false) => [{ kind: 'agent', ...more }, missing]
  const password = [{ kind: 'password' }, false]
  // Windows에서는 파이프로. 저장하는 모양은 `\\.\pipe\…`
  const sock = agentAt('a')
  const op = process.platform === 'win32' ? agentAt('op') : { written: '/tmp/op.sock', saved: '/tmp/op.sock' }

  assert.deepEqual(await auth('IdentityFile ~/.ssh/op.pub\nIdentityAgent ' + sock.written), agent({ identityAgent: sock.saved, publicKey: '~/.ssh/op.pub' }))
  assert.deepEqual(await auth('IdentityFile ~/.ssh/gone.pub'), agent({ publicKey: '~/.ssh/gone.pub' }, true))
  assert.deepEqual(await auth('IdentityFile ~/.ssh/op\nIdentityAgent ' + sock.written), agent({ identityAgent: sock.saved, publicKey: '~/.ssh/op.pub' }))
  assert.deepEqual(await auth('IdentityFile ~/.ssh/gone\nIdentityFile ~/.ssh/work\nIdentityAgent ' + sock.written), key('~/.ssh/work'))
  assert.deepEqual(await auth('IdentityFile ~/.ssh/gone\nIdentityFile ~/.ssh/other'), key('~/.ssh/gone', true))
  assert.deepEqual(await auth('IdentityAgent ' + sock.written), agent({ identityAgent: sock.saved }))
  assert.deepEqual(await auth('IdentityAgent SSH_AUTH_SOCK'), agent())
  assert.deepEqual(await auth('IdentityAgent $OP', files, { OP: op.written }), agent({ identityAgent: op.saved }))
  assert.deepEqual(await auth('IdentityAgent none'), key('~/.ssh/id_ed25519'))
  assert.deepEqual(await auth('IdentityAgent none', {}), password)
  assert.deepEqual(await auth(''), key('~/.ssh/id_ed25519'))
  assert.deepEqual(await auth('', { id_rsa: 'k' }), key('~/.ssh/id_rsa'))
  assert.deepEqual(await auth('', {}), agent())
  assert.deepEqual(await auth('IdentityFile none'), agent())
  for (const line of ['PubkeyAuthentication no', 'PreferredAuthentications password,publickey', 'PreferredAuthentications keyboard-interactive']) {
    assert.deepEqual(await auth(`IdentityFile ~/.ssh/work\n${line}`), password, line)
  }
  assert.deepEqual(await auth('IdentityFile ~/.ssh/work\nPreferredAuthentications publickey,password'), key('~/.ssh/work'))
})

// 흉내: 홈은 이 OS의 임시 폴더라, 맥에서는 경로 규칙만 posix로
test('Windows: agent는 파이프만. 파일 경로를 적으면 저장하지 않고, 다른 agent에게 대신 묻지도 않는다', async (t) => {
  t.after(usePlatform('win32', process.platform === 'win32' ? {} : { path: posixPaths }))
  const auth = async (lines: string, files: Record<string, string> = {}) => (await one(`Host a\n${lines}`, files)).auth
  assert.deepEqual(await auth('IdentityAgent //./pipe/op'), { kind: 'agent', identityAgent: '\\\\.\\pipe\\op' })
  for (const written of ['~/a.sock', '/tmp/a.sock']) {
    assert.deepEqual(await auth(`IdentityAgent ${written}`, { id_ed25519: 'k' }), { kind: 'key', path: '~/.ssh/id_ed25519' }, written)
    assert.deepEqual(await auth(`IdentityAgent ${written}`), { kind: 'password' }, written)
    assert.deepEqual(await auth(`IdentityFile ~/.ssh/gone\nIdentityAgent ${written}`), { kind: 'key', path: '~/.ssh/gone' }, written)
  }
})

test('추가할 수 없는 것은 이유를 붙여 남긴다', async () => {
  const config = [
    'Host jump\n  ProxyJump bastion', 'Host cmd\n  ProxyCommand nc %h %p', 'Host off\n  ProxyCommand none\n  ProxyJump later',
    'Host off2\n  ProxyJump none\n  ProxyCommand later', 'Host github.com\n  User git', 'Host gh\n  HostName GitHub.com.',
    'Host repo\n  User git', 'Host port\n  Port 70000', 'Host word\n  Port ssh', 'Host dash\n  HostName -oProxyCommand=x',
    'Host ctl\n  HostName a\x01b', 'Host user\n  User -x'
  ].join('\n')
  const { hosts } = await list(home(config))
  assert.deepEqual(
    hosts.map((h) => `${h.alias} ${h.blocked?.reason ?? 'ok'}`),
    ['jump jump', 'cmd jump', 'off ok', 'off2 ok', 'github.com not-a-server', 'gh not-a-server', 'repo not-a-server', 'port invalid', 'word invalid', 'dash invalid', 'ctl invalid', 'user invalid']
  )
  assert.equal(hosts.find((h) => h.alias === 'word')!.blocked!.message, '포트가 숫자가 아니에요. config의 Port 줄을 고쳐 주세요')
  assert.deepEqual(
    ['jump', 'cmd', 'github.com', 'port'].map((alias) => hosts.find((h) => h.alias === alias)!.blocked!.message),
    ['다른 서버를 거쳐 접속하는 서버예요', '다른 프로그램을 거쳐 접속하는 서버예요', 'Git 전용', '포트는 1~65535 사이여야 해요. config의 Port 줄을 고쳐 주세요']
  )
})

test('파일: 없음, 권한 없음, 다른 사용자가 고칠 수 있음, 폴더, FIFO, 너무 큼', posix, async () => {
  const failed = async (dir: string) => {
    const result = await readSshConfig({ home: dir, env: {}, localUser: 'me', uid: process.getuid!() })
    assert.ok(!result.ok)
    return [result.code, result.message]
  }
  assert.deepEqual(await failed(home(null)), ['not-found', '~/.ssh/config 파일이 없어요'])
  const locked = home('Host a')
  chmodSync(join(locked, '.ssh', 'config'), 0o000)
  if (process.getuid!() !== 0) assert.equal((await failed(locked))[0], 'denied')
  for (const mode of [0o620, 0o602]) {
    const open = home('Host a')
    chmodSync(join(open, '.ssh', 'config'), mode)
    assert.deepEqual(await failed(open), ['unsafe', '~/.ssh/config는 다른 사용자가 고칠 수 있는 파일이라 읽지 않았어요'])
  }
  const readable = home('Host a')
  chmodSync(join(readable, '.ssh', 'config'), 0o644)
  assert.equal((await list(readable)).hosts.length, 1)
  const stranger = await readSshConfig({ home: home('Host a'), env: {}, localUser: 'me', uid: process.getuid!() + 1 })
  assert.equal(!stranger.ok && stranger.code, 'unsafe')

  const folder = home(null)
  mkdirSync(join(folder, '.ssh', 'config'))
  assert.equal((await failed(folder))[0], 'not-file')
  const fifo = home(null)
  execFileSync('mkfifo', [join(fifo, '.ssh', 'config')])
  assert.equal((await failed(fifo))[0], 'not-file')
  assert.equal((await failed(home('#'.repeat(configFileMaxBytes + 1))))[0], 'too-large')

  // 링크는 따라간다
  const linked = home(null, { real: 'Host a' })
  symlinkSync(join(linked, '.ssh', 'real'), join(linked, '.ssh', 'config'))
  assert.equal((await list(linked)).hosts.length, 1)

  // Include한 파일도 같다. 읽지 못한 것만 빼고 알린다
  const dir = home('Include open fifo /dev/null folder ok\nHost a', { open: 'Host o', ok: 'Host k', 'folder/x': '' })
  chmodSync(join(dir, '.ssh', 'open'), 0o666)
  execFileSync('mkfifo', [join(dir, '.ssh', 'fifo')])
  const result = await list(dir)
  assert.deepEqual(brief(result.hosts), ['k me@k:22', 'a me@a:22'])
  assert.deepEqual(result.unread.map((u) => u.reason), ['unsafe', 'not-file', 'not-file', 'not-file'])
})

test('Windows: 권한은 보지 않고, 드라이브 글자와 \\ 경로를 안다', () => {
  const restore = usePlatform('win32')
  try {
    const base = 'C:\\Users\\me\\.ssh'
    const full = (value: string) => configPath(value, 'C:\\Users\\me', base)
    assert.equal(full('~/.ssh/id'), 'C:\\Users\\me\\.ssh\\id')
    assert.equal(full('~\\keys\\id'), 'C:\\Users\\me\\keys\\id')
    assert.equal(full('D:\\k\\id'), 'D:\\k\\id')
    assert.equal(full('conf.d\\*.conf'), `${base}\\conf.d\\*.conf`)
    assert.equal(configPath('keys\\id', 'C:\\Users\\me'), null)
    // 권한을 보지 않아서, 주인이 다르다고 해도 읽는다
    const path = join(tempDir(), 'config')
    writeFileSync(path, 'Host a', { mode: 0o666 })
    assert.equal(typeof fileReader(1).load(path), 'object')
  } finally {
    restore()
  }
})

test('큰 파일과 많은 이름: main을 오래 붙잡지 않는다', async (t) => {
  const config = Array.from({ length: 500 }, (_, i) => `Host h${i} *.h${i}\n  HostName 10.0.${i >> 8}.${i & 255}\n  User u\n${'  SetEnv A=1\n'.repeat(17)}`).join('')
  assert.equal(config.split('\n').length - 1, 10_000)
  const dir = home(config)
  let longest = 0
  let last = performance.now()
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last)
    last = performance.now()
  }, 1)
  const started = performance.now()
  const result = await list(dir)
  const took = performance.now() - started
  clearInterval(timer)
  longest = Math.max(longest, performance.now() - last)
  t.diagnostic(`10000줄, 이름 500개: ${Math.round(took)}ms, 가장 오래 붙잡은 것 ${Math.round(longest)}ms`)
  assert.equal(result.hosts.length, 500)
  assert.ok(took < 5000, `${took}`)

  const many = await list(home(Array.from({ length: hostsMax + 5 }, (_, i) => `Host n${i}`).join('\n')))
  assert.deepEqual([many.hosts.length, many.truncated], [hostsMax, true])
})

const hasSsh = spawnSync('ssh', ['-V']).status === 0

/** ssh에 넘기는 환경. 사용자의 agent 같은 것은 빼고, Windows의 ssh가 돌려면 필요한 것만 더한다 */
const SSH_ENV = Object.fromEntries(
  ['PATH', ...(process.platform === 'win32' ? ['SystemRoot', 'SystemDrive', 'windir', 'ProgramData', 'USERPROFILE', 'USERNAME', 'TEMP', 'TMP'] : [])].map((name) => [name, process.env[name]])
)

/** 접속하지 않고 설정만 찍는다. 부르는 파일에 exec가 없고 Include는 절대 경로뿐이어야 한다 */
function sshG(file: string, name: string): Record<string, string[]> {
  const ssh = (args: string[]) => spawnSync('ssh', args, { encoding: 'utf8', env: SSH_ENV })
  const run = ssh(['-G', '-F', file, name])
  if (run.status !== 0) {
    // 까닭과 어느 ssh인지. CI의 기록만 보고 알 수 있게
    const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ssh'], { encoding: 'utf8' }).stdout
    assert.fail(`ssh -G가 ${run.status ?? run.error ?? run.signal}로 끝났어요\n${ssh(['-v', '-G', '-F', file, name]).stderr}\n${ssh(['-V']).stderr}${where}`)
  }
  const found: Record<string, string[]> = {}
  for (const line of run.stdout.split(/\r?\n/)) {
    const space = line.indexOf(' ')
    ;(found[line.slice(0, space)] ??= []).push(line.slice(space + 1))
  }
  return found
}

test('ssh -G와 같다: hostname, port, user, identityfile, proxyjump', { skip: !hasSsh }, () => {
  const dir = tempDir()
  const included = join(dir, 'included')
  writeFileSync(included, 'Port 2400\nIdentityFile /k/included\nHost inc\n  HostName inc.example\n', { mode: 0o600 })
  const config = [
    'Host web-* !web-db', '  HostName %h.example.com', '  User deploy', '  IdentityFile ~/.ssh/web',
    'Host web-db', '  HostName=10.0.0.5', '  ProxyJump bastion',
    'Host mini 192.168.0.10', '  HostName 192.168.0.10', '  Port "2222"',
    'Host upper', '  HOSTNAME Upper.Example.COM', '  user MixedCase',
    'Host none', '  ProxyJump none', 'Host none', '  ProxyJump late',
    'Match host *.example.com user deploy', '  Port 2300', '  IdentityFile "/k/with space"',
    'Match originalhost solo,other localuser nobody-here', '  Port 1',
    'Match originalhost solo', '  User matched  # 주석', '  IdentityFile ~/.ssh/web',
    'Host withinc', `  Include ${included}`,
    'Host *', '  User fallback', '  IdentityFile ~/.ssh/common', '  IdentityFile ~/.ssh/web', ''
  ].join('\n')
  const file = join(dir, 'config')
  writeFileSync(file, config, { mode: 0o600 })
  const { lines } = parseConfig(config)
  const context = {
    home: dir,
    env: {},
    localUser: userInfo().username,
    include: (pattern: string) => (pattern === included ? [{ path: included, lines: parseConfig('Port 2400\nIdentityFile /k/included\nHost inc\n  HostName inc.example\n').lines }] : []),
    clock: { check: () => {}, pause: async () => {} }
  }
  for (const name of ['web-1', 'web-db', 'mini', '192.168.0.10', 'upper', 'none', 'solo', 'withinc', 'inc', 'unknown', 'UPPER']) {
    const theirs = sshG(file, name)
    const ours: Resolved = resolve(name, { path: file, lines }, context, new Set())
    const mine = toHost(name, ours, context)
    const jump = ours.proxyKind === 'proxyjump' && ours.proxy !== 'none' ? ours.proxy : undefined
    assert.deepEqual(
      [mine.host, String(mine.port), mine.user, ours.identityFiles, jump],
      [theirs['hostname']![0], theirs['port']![0], theirs['user']![0], theirs['identityfile'], theirs['proxyjump']?.[0]],
      name
    )
  }
})

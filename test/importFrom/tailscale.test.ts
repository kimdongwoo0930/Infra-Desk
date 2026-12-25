// tailscale의 답을 읽는 것. 가짜 실행 파일과 만든 JSON만 쓴다
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseStatus } from '../../src/main/importFrom/tailscale/parse'
import { createTailscaleReader, tailscaleCandidates, type TailscaleOptions } from '../../src/main/importFrom/tailscale/read'
import { usePlatform } from '../../src/main/system/platform'
import { tempDir } from '../helpers/temp'

const posix = { skip: process.platform === 'win32' }

const device = (name: string, ip: string, os: string, more: object = {}) => ({
  HostName: name,
  DNSName: `${name}.tail1.ts.net.`,
  OS: os,
  TailscaleIPs: [ip, 'fd7a:115c:a1e0::1'],
  Online: true,
  LastSeen: '0001-01-01T00:00:00Z',
  UserID: 1,
  ...more
})

const STATUS = {
  BackendState: 'Running',
  MagicDNSSuffix: 'tail1.ts.net',
  CurrentTailnet: { Name: 'someone@example.com', MagicDNSSuffix: 'tail1.ts.net' },
  Self: device('mbp', '100.64.0.2', 'macOS'),
  Peer: {
    a: device('web', '100.88.3.17', 'linux', { sshHostKeys: ['ssh-ed25519 AAAA'] }),
    b: device('pc', '100.70.5.9', 'windows', { Online: false, LastSeen: '2026-12-22T01:00:00Z' }),
    c: device('phone', '100.90.1.11', 'iOS'),
    d: device('web', '100.90.1.13', 'linux', { DNSName: 'web.other.ts.net.' }),
    e: device('shared', '100.90.1.14', 'linux', { ShareeNode: true }),
    f: device('exit', '100.90.1.15', 'linux', { Location: { Country: 'x' } }),
    g: device('bad\u202ename\x07', '100.90.1.16', 'free\nbsd', { DNSName: '' }),
    h: device('outside', '8.8.8.8', 'linux'),
    i: 'not an object',
    j: device('long'.repeat(40), '100.90.1.17', 'android', { LastSeen: 5, Online: 'yes' })
  },
  User: { '1': { LoginName: 'someone@example.com', DisplayName: 'Someone' } }
}

test('기기: 이름, IP, OS, 켜짐, 마지막 때, ssh, 이유만. 사람의 정보는 싣지 않는다', () => {
  const found = parseStatus(JSON.stringify(STATUS), 'me')!
  assert.ok(found.state === 'on')
  assert.deepEqual([found.tailnet, found.suggestedUser], ['tail1.ts.net', 'me'])
  assert.deepEqual(
    found.devices.map((d) => [d.name, d.ip, d.os, d.online, d.blocked?.reason]),
    [
      ['mbp', '100.64.0.2', 'macOS', true, 'this-device'],
      ['badname', '100.90.1.16', 'freebsd', true, undefined],
      ['long'.repeat(16), '100.90.1.17', 'Android', false, 'mobile'],
      ['pc', '100.70.5.9', 'Windows', false, 'windows'],
      ['phone', '100.90.1.11', 'iOS', true, 'mobile'],
      // 남의 tailnet의 기기는 전체 이름. 내 web은 짧은 이름 그대로
      ['web', '100.88.3.17', 'Linux', true, undefined],
      ['web.other.ts.net', '100.90.1.13', 'Linux', true, undefined]
    ]
  )
  const pc = found.devices.find((d) => d.name === 'pc')!
  assert.deepEqual([pc.lastSeenAt, pc.ssh, pc.mobile], [Date.parse('2026-12-22T01:00:00Z'), false, false])
  assert.equal(found.devices.find((d) => d.ip === '100.88.3.17')!.ssh, true)
  assert.deepEqual(
    ['100.88.3.17', '100.90.1.13'].map((ip) => found.devices.find((d) => d.ip === ip)!.addresses),
    [['100.88.3.17', 'web.tail1.ts.net', 'web'], ['100.90.1.13', 'web.other.ts.net']]
  )
  assert.doesNotMatch(JSON.stringify(found), /example\.com|Someone/)
})

test('기기의 ID, 전체 이름, 주인. ID는 정한 글자만 받고 자른다', () => {
  const status = {
    BackendState: 'Running',
    CurrentTailnet: { MagicDNSSuffix: 'tail1.ts.net' },
    Self: device('mbp', '100.64.0.2', 'macOS', { ID: 'nSelf1CNTRL' }),
    Peer: {
      a: device('web', '100.88.3.17', 'linux', { ID: 'n'.repeat(200) }),
      b: device('box', '100.88.3.18', 'linux', { ID: 'no good', DNSName: 'box.other.ts.net.' }),
      c: device('pc', '100.88.3.19', 'linux', { ID: 7, DNSName: '' })
    }
  }
  const found = parseStatus(JSON.stringify(status), 'me')!
  assert.ok(found.state === 'on')
  assert.deepEqual(
    Object.fromEntries(found.devices.map((d) => [d.ip, [d.id, d.dns, d.owner]])),
    {
      '100.64.0.2': ['nSelf1CNTRL', 'mbp.tail1.ts.net', 'mine'],
      '100.88.3.17': ['n'.repeat(64), 'web.tail1.ts.net', 'mine'],
      '100.88.3.18': ['', 'box.other.ts.net', 'shared'],
      '100.88.3.19': ['', '', 'unknown']
    }
  )
  // 내 tailnet을 모르면 남의 것인지도 모른다
  const nameless = parseStatus(JSON.stringify({ ...status, CurrentTailnet: {} }), 'me')!
  assert.ok(nameless.state === 'on')
  assert.equal(nameless.devices.find((d) => d.ip === '100.88.3.18')!.owner, 'unknown')
})

test('상태를 가른다. 모양이 다른 것은 모르는 것', () => {
  const of = (value: unknown) => parseStatus(JSON.stringify(value), 'me')
  assert.deepEqual(of({ BackendState: 'Stopped' }), { state: 'off' })
  assert.deepEqual(of({ BackendState: 'NeedsLogin' }), { state: 'logged-out', approval: false })
  assert.deepEqual(of({ BackendState: 'NeedsMachineAuth' }), { state: 'logged-out', approval: true })
  assert.deepEqual(of({ BackendState: 'Running', Peer: null, Self: 5 }), { state: 'on', tailnet: '', suggestedUser: 'me', devices: [] })
  for (const bad of [{}, { BackendState: 'Else' }, [], 'x', null]) assert.equal(of(bad), undefined, JSON.stringify(bad))
  assert.equal(parseStatus('failed to connect', 'me'), undefined)
})

test('실행 파일은 정해 둔 자리에서만. Windows는 ProgramFiles 아래', () => {
  const restore = usePlatform('win32')
  try {
    assert.deepEqual(tailscaleCandidates({ ProgramFiles: 'D:\\Apps', PATH: 'C:\\evil' }), ['D:\\Apps\\Tailscale\\tailscale.exe'])
    assert.deepEqual(tailscaleCandidates({}), ['C:\\Program Files\\Tailscale\\tailscale.exe'])
  } finally {
    restore()
  }
  for (const [name, first] of [['darwin', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'], ['linux', '/usr/bin/tailscale']] as const) {
    const back = usePlatform(name)
    assert.equal(tailscaleCandidates({ PATH: '/evil' })[0], first)
    back()
  }
})

/** 부를 때마다 받은 인자와 환경을 남기는 가짜 실행 파일 */
function fake(body: string) {
  const dir = tempDir()
  const file = join(dir, 'tailscale')
  writeFileSync(file, `#!/bin/sh\necho "$@|$TAILSCALE_BE_CLI|$SECRET|$PATH" >> '${dir}/calls'\n${body}\n`)
  chmodSync(file, 0o755)
  const calls = (): string[] => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : [])
  const reader = (options: TailscaleOptions = {}) =>
    createTailscaleReader({ paths: [join(dir, 'none'), file], env: { SECRET: 'x', PATH: '/evil' }, localUser: 'me', ...options })
  return { dir, calls, reader }
}

test('status --json만, TAILSCALE_BE_CLI=1, 필요한 환경만', posix, async () => {
  const f = fake(`echo '{"BackendState":"Stopped"}'`)
  assert.deepEqual(await f.reader()(), { state: 'off' })
  assert.deepEqual(f.calls(), ['status --json|1||/usr/bin:/bin'])
})

test('설치 안 됨, JSON 없이 실패(꺼짐), JSON과 함께 실패, 엉뚱한 답, 시간 넘김, 너무 큼', posix, async () => {
  assert.deepEqual(await createTailscaleReader({ paths: [join(tempDir(), 'none'), tempDir()] })(), { state: 'not-installed' })
  assert.deepEqual(await fake('echo "failed to connect" >&2; exit 1').reader()(), { state: 'off' })
  assert.deepEqual(await fake(`echo '{"BackendState":"NeedsLogin"}'; exit 1`).reader()(), { state: 'logged-out', approval: false })
  assert.deepEqual(await fake('echo hello').reader()(), { state: 'unreadable' })
  const started = Date.now()
  assert.deepEqual(await fake('exec sleep 30').reader({ timeoutMs: 200 })(), { state: 'unreadable' })
  assert.ok(Date.now() - started < 10_000)
  assert.deepEqual(await fake('exec head -c 5000000 /dev/zero').reader()(), { state: 'unreadable' })
})

test('동시에 여러 번 부르면 하나만 돈다. 모두 그만두면 프로세스를 끝낸다', posix, async () => {
  const f = fake(`sleep 0.3; echo '{"BackendState":"Stopped"}'`)
  const read = f.reader()
  const both = await Promise.all([read(), read()])
  assert.deepEqual(both, [{ state: 'off' }, { state: 'off' }])
  assert.equal(f.calls().length, 1)
  await read()
  assert.equal(f.calls().length, 2)

  const slow = fake(`echo $$ > "$0.pid"; exec sleep 30`)
  const run = slow.reader()
  const [a, b] = [new AbortController(), new AbortController()]
  const first = run(a.signal)
  const second = run(b.signal)
  const pidFile = join(slow.dir, 'tailscale.pid')
  while (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8').trim()) await sleep(20)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  a.abort()
  assert.deepEqual(await first, { state: 'unreadable' })
  process.kill(pid, 0) // 아직 기다리는 쪽이 있다
  b.abort()
  assert.deepEqual(await second, { state: 'unreadable' })
  const alive = () => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  for (let i = 0; i < 200 && alive(); i++) await sleep(20)
  assert.equal(alive(), false)
})

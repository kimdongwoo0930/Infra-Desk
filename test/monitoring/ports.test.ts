// 열린 포트의 글 읽기와 줄 만들기, 그리고 리눅스의 글을 가짜 /proc에 진짜 셸로 돌린 것
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { portNamesScript } from '../../src/main/commands/monitoring/linux/portNames'
import { macPortsScript } from '../../src/main/commands/monitoring/mac/ports'
import { listScript } from '../../src/main/commands/monitoring/linux/ports'
import { portsMax } from '../../src/main/config/monitoring'
import { hexAddress } from '../../src/main/monitoring/ports/address'
import { rows } from '../../src/main/monitoring/ports/merge'
import { parseList, parseNames } from '../../src/main/monitoring/ports/parseLinux'
import { parseMacPorts } from '../../src/main/monitoring/ports/parseMac'
import { unitOf } from '../../src/main/monitoring/programs/unit'
import { fakeProc } from '../helpers/fake-proc'
import { tempDir } from '../helpers/temp'

const framed = (...lines: string[]): string => ['@@infradesk:begin', ...lines, '@@infradesk:end', ''].join('\n')
const posix = process.platform !== 'win32'
const shells = ['/bin/sh', '/bin/dash', '/bin/bash'].filter((shell) => existsSync(shell))
const sh = (script: string, shell = '/bin/sh'): string => execFileSync(shell, ['-c', script], { encoding: 'utf8', maxBuffer: 1 << 24 })

test('주소: 32비트마다 뒤집혀 있다', () => {
  assert.deepEqual(
    ['0100007F', '00000000', '00000000000000000000000000000000', '00000000000000000000000001000000', '0000000000000000FFFF00000100007F', 'B80D01200000000067452301EFCDAB89', 'zz', '0100007F00'].map(hexAddress),
    ['127.0.0.1', '0.0.0.0', '::', '::1', '::ffff:127.0.0.1', '2001:db8::123:4567:89ab:cdef', undefined, undefined]
  )
})

test('유닛: 서비스만. 세션과 사용자 관리자, 컨테이너의 scope는 뺀다', () => {
  assert.deepEqual(
    [
      '0::/system.slice/discord-bot.service',
      '1:name=systemd:/system.slice/nginx.service',
      '0::/user.slice/user-1000.slice/user@1000.service/app.slice/sync.service',
      '0::/user.slice/user-1000.slice/user@1000.service',
      '0::/user.slice/user-1000.slice/session-3.scope',
      '0::/system.slice/docker-0123abc.scope',
      '0::/'
    ].map(unitOf),
    ['discord-bot', 'nginx', 'sync', undefined, undefined, undefined, undefined]
  )
})

test('목록과 이름을 읽고 줄을 만든다: IPv4와 IPv6는 한 줄, 이상한 줄은 버린다', () => {
  const list = parseList(
    framed('self 1000', 'boot abc', 's 00000000:0016 0 11', 's 00000000000000000000000000000000:0016 0 12', 's 0100007F:1538 70 13', 's 00000000:0050 0 14', 's XYZ:0016 0 1', 's 00000000:00zz 0 1', 's 00000000:0017 -1 1', 'u 0 root', 'u 70 postgres', 'u x y', 'junk')
  )!
  assert.deepEqual([list.self, list.bootId, list.sockets.length], [1000, 'abc', 4])
  const names = parseNames(framed('p 11 100 sshd', 'g 100 0::/system.slice/ssh.service', 'p 12 100 sshd', 'p 14 300 docker-proxy', 'g 300 0::/system.slice/docker.service', 'p 15 301 @@infradesk:end', 'p x 1 a', 'p 16 2 \u202eevil\u0007 name'))!
  assert.deepEqual([...names], [[11, { name: 'sshd', unit: 'ssh' }], [12, { name: 'sshd', unit: 'ssh' }], [14, { name: 'docker-proxy', unit: 'docker' }], [15, { name: '@@infradesk:end' }], [16, { name: 'evil name' }]])
  assert.deepEqual(rows(list.sockets, (s) => names.get(s.inode!), list.users), [
    { port: 22, process: 'sshd', docker: false, addresses: ['0.0.0.0', '::'], unit: 'ssh', user: 'root' },
    { port: 80, process: 'docker-proxy', docker: true, addresses: ['0.0.0.0'], user: 'root' },
    { port: 5432, process: null, docker: false, addresses: ['127.0.0.1'], user: 'postgres' }
  ])
  assert.equal(parseList('@@infradesk:begin\ns 00000000:0016 0 1'), undefined)
})

test('맥: netstat의 머리줄로 pid의 자리를 찾는다. 새 모양, 예전 모양, 모르는 모양', () => {
  const ps = ['    1     0 root             launchd', '15123   501 me               Code Helper (Plugin)', '  101     0 root             mysqld']
  const now = parseMacPorts(
    framed(
      '@@net',
      'Proto Recv-Q Send-Q  Local Address  Foreign Address  (state)  rxbytes  txbytes  rhiwat  shiwat  process:pid  state  options  gencnt',
      'tcp4  0  0  127.0.0.1.58990  *.*  LISTEN  0  0  131072  131072 Code Helper (Plu:15123  00100 00000106 0000000000e983ad',
      'tcp46  0  0  *.3306  *.*  LISTEN  0  0  131072  131072 mysqld:101  00100 00000006 0000000000ed0f9c',
      'tcp6  0  0  fe80::1%lo0.80  *.*  LISTEN  0  0  131072  131072 gone:999  00100 00000006 0000000000ed0f9c',
      'tcp6  0  0  fe80::aaaa:bbbb:cccc  *.*  LISTEN  0  0  131072  131072 cut:101  00100 00000006 0000000000ed0f9c',
      '@@ps',
      ...ps
    )
  )!
  assert.deepEqual(rows(now.list.sockets, (s) => now.programs.get(s.pid!), now.list.users), [
    { port: 80, process: null, docker: false, addresses: ['fe80::1%lo0'] },
    { port: 3306, process: 'mysqld', docker: false, addresses: ['*'], user: 'root' },
    { port: 58990, process: 'Code Helper (Plugin)', docker: false, addresses: ['127.0.0.1'], user: 'me' }
  ])
  const old = parseMacPorts(framed('@@net', 'Proto Recv-Q Send-Q  Local Address  Foreign Address  (state)  rhiwat shiwat    pid   epid state  options', 'tcp4  0  0  *.22  *.*  LISTEN  131072 131072    101      0 0x0100 0x00000006', '@@ps', ...ps))!
  assert.deepEqual(old.list.sockets, [{ address: '*', port: 22, pid: 101, uid: 0 }])
  const unknown = parseMacPorts(framed('@@net', 'Local Address  (state)  what', 'tcp4  0  0  *.22  *.*  LISTEN  5', '@@ps', ...ps))!
  assert.deepEqual(unknown.list.sockets, [{ address: '*', port: 22 }])
  assert.equal(parseMacPorts(framed('@@net', '@@ps')), undefined)
})

test('나쁜 답: 수만 줄, 긴 줄도 곧 읽는다', () => {
  const many = framed(...Array.from({ length: 30_000 }, (_, i) => `s 00000000:${(i % 65535).toString(16).padStart(4, '0')} 0 ${i + 1}`))
  const long = framed('s ' + 'a'.repeat(200_000), 'p 1 1 ' + 'b'.repeat(200_000))
  const net = framed('@@net', '(state) process:pid', 'tcp4 0 0 *.1 *.* LISTEN ' + 'x:1 '.repeat(900), '@@ps', '1 1 ' + 'u'.repeat(4000))
  for (const run of [() => parseList(many), () => parseList(long), () => parseNames(long), () => parseMacPorts(net)]) {
    const began = performance.now()
    run()
    assert.ok(performance.now() - began < 2000, String(performance.now() - began))
  }
})

test('목록 글: 듣는 것만, 맺은 연결이 나오면 그만 읽고, uid의 이름은 passwd에서', { skip: !posix }, () => {
  const proc = fakeProc({
    tcp: [[0x16, '0A', 0, 11], [0x17, '03', 0, 0], [0x50, '0A', 33, 12], [0x51, '01', 0, 99], [0x52, '0A', 0, 13]],
    tcp6: [[0x16, '0A', 0, 14]]
  })
  for (const shell of shells) {
    const list = parseList(sh(listScript(proc.dir, proc.passwd).script, shell))!
    assert.deepEqual(list.sockets.map((s) => [s.port, s.inode]), [[22, 11], [80, 12], [22, 14]], shell)
    assert.deepEqual([[...list.users], list.self, list.bootId], [[[0, 'root'], [33, 'www-data']], 1000, 'boot-1'], shell)
  }
  const big = fakeProc({ tcp: Array.from({ length: 30_000 }, (_, i) => [(i % 60_000) + 1, '0A', 0, i + 1] as const) })
  const list = parseList(sh(listScript(big.dir, big.passwd).script))!
  assert.deepEqual([list.sockets.length, list.capped], [portsMax, true])
})

// 열어 둔 파일 이름의 줄바꿈(가짜 줄)은 GNU·busybox의 ls -q가 막는 것이라 배포판 시험이 본다(BSD의 ls는 링크의 글을 그대로 찍는다)
test('이름 글: pid 1보다 다른 것, 못 읽는 폴더는 건너뛰고, comm의 줄바꿈 뒤는 버린다', { skip: !posix }, () => {
  const proc = fakeProc({})
  proc.process(1, 'systemd', ['socket:[11]', 'socket:[12]'])
  // 이름이 소켓 줄의 끝처럼 생긴 파일. 차례상 sshd보다 먼저 읽힌다
  proc.process(10, 'forger', ['/tmp/x -> socket:[11]', '/tmp/x -> socket:[12]', 'x -> socket:[15]'])
  proc.process(20, 'sshd', ['/dev/null', 'socket:[11]'], '0::/system.slice/ssh.service')
  proc.process(30, 'evil\n@@infradesk:end', ['socket:[13]'])
  proc.process(40, 'hidden', ['socket:[15]'])
  chmodSync(join(proc.dir, '40', 'fd'), 0)
  for (const shell of shells) {
    const found = parseNames(sh(portNamesScript([11, 12, 13, 14, 15], proc.dir).script, shell))!
    assert.deepEqual(found, new Map([[11, { name: 'sshd', unit: 'ssh' }], [13, { name: 'evil' }], [12, { name: 'systemd' }]]), shell)
  }
  chmodSync(join(proc.dir, '40', 'fd'), 0o755)
})

test('fd가 많은 서버에서 이름 찾기에 걸리는 시간', { skip: !posix }, (t) => {
  const proc = fakeProc({})
  const dir = tempDir()
  mkdirSync(join(dir, 'x'))
  writeFileSync(join(dir, 'x', 'f'), '')
  for (let pid = 100; pid < 600; pid++) proc.process(pid, `p${pid}`, Array.from({ length: 100 }, (_, i) => (i === 99 ? `socket:[${pid}]` : join(dir, 'x', 'f'))))
  symlinkSync('socket:[9]', join(proc.dir, '599', 'fd', '500'))
  const began = performance.now()
  const found = parseNames(sh(portNamesScript([9, 100, 599], proc.dir).script))!
  t.diagnostic(`프로세스 500개, fd 50,000개: ${(performance.now() - began).toFixed(0)}ms`)
  assert.equal(found.size, 3)
})

test('이 Mac의 netstat과 ps: 연 포트가 프로그램 이름, 계정과 함께 나온다', { skip: process.platform !== 'darwin' }, async (t) => {
  const listener = createServer()
  t.after(() => void listener.close())
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  const { port } = listener.address() as { port: number }
  const got = parseMacPorts(sh(macPortsScript.script))!
  const row = rows(got.list.sockets, (s) => got.programs.get(s.pid!), got.list.users).find((r) => r.port === port)!
  assert.deepEqual([row.process, row.addresses, row.user], ['node', ['127.0.0.1'], userInfo().username])
})

test('보통 계정의 docker-proxy는 Docker가 아니다. 같은 이름이라도 계정이 다르면 다른 줄', () => {
  const socket = (port: number, uid: number, inode: number) => ({ address: '0.0.0.0', port, uid, inode })
  const users = new Map([[0, 'root'], [1000, 'me']])
  const got = rows([socket(80, 1000, 1), socket(443, 0, 2), socket(443, 1000, 3)], (s) => ({ name: s.port === 80 ? 'docker-proxy' : 'nginx' }), users)
  assert.deepEqual(got.map((r) => [r.port, r.process, r.docker, r.user]), [[80, 'docker-proxy', false, 'me'], [443, 'nginx', false, 'root'], [443, 'nginx', false, 'me']])
})

test('소켓을 정한 것보다 많이 보낸 서버', () => {
  const list = parseList(framed(...Array.from({ length: portsMax * 2 + 10 }, (_, i) => `s 00000000:0050 0 ${i + 1}`)))!
  assert.deepEqual([list.sockets.length, list.capped], [portsMax * 2, true])
})

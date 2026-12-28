// 지우는 글이 스스로 막는지. rm은 글에서 echo로 바꿔서 돌려 잘못돼도 아무것도 지우지 않는다
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rootInput } from '../../src/main/commands/files/common/admin'
import { stoppable } from '../../src/main/commands/files/common/stoppable'
import { accessScript, batches, discardScript, OP_EXIT, placeScript, removeScript, sumsScript } from '../../src/main/commands/files/common/ops'
import { isProtected, protectedLines } from '../../src/main/commands/files/common/protected'
import { onlyMine } from '../../src/main/commands/files/common/private'
import { overwriteScript, RESOLVE_GONE, resolveScript, SAVE_EXIT } from '../../src/main/commands/files/common/save'
import { stdinScriptLine } from '../../src/main/commands/run'

const marks = { start: 'start', done: 'done' }
const run = (script: string): number | null => spawnSync('/bin/sh', ['-s'], { input: script.replace(/\brm -rf\b/g, 'echo'), env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' } }).status

test('폴더 삭제는 이름이 비었거나 .이거나 /가 있으면 스스로 그만둔다', { skip: process.platform === 'win32' }, () => {
  const parent = mkdtempSync(join(tmpdir(), 'idr-guard-'))
  mkdirSync(join(parent, 'sub'))
  try {
    for (const name of ['', '.', '..', 'sub/', 'a/b', '/etc']) assert.equal(run(removeScript(parent, name, marks).script), OP_EXIT.protected, name)
  } finally {
    rmdirSync(join(parent, 'sub'))
    rmdirSync(parent)
  }
})

test('임시 파일 삭제는 우리가 만든 이름만 받는다', { skip: process.platform === 'win32' }, () => {
  const hex = '0123456789abcdef01234567'
  for (const path of ['/tmp/a', '/', `/tmp/.infradesk-${hex.slice(1)}`, `/tmp/.infradesk-${hex.slice(1)}g`, `/tmp/infradesk-${hex}`, `/tmp/.infradesk-${hex}/x`]) {
    assert.equal(run(discardScript(path, marks).script), OP_EXIT.protected, path)
  }
  assert.equal(run(discardScript(`/nonexistent/.infradesk-${hex}`, marks).script), 0)
})

const REFUSED = ['/usr', '/usr/bin/env', '/usr/local', '/lib64', '/libexec/x', '/boot/grub', '/proc/1', '/private/var/db/x', '/private', '/private/var', '/private/etc', '/etc/passwd', '/etc/ssh/sshd_config', '/private/etc/sudoers.d/a', '/ETC/Shadow', '/System/Library', '/home/alice', '/Users/bob', '/root', '/private/var/root', '/etc/crypttab', '/etc/inittab', '/etc/systemd', '/etc/systemd/system', '/etc/netplan', '/etc/NetworkManager', '/etc/init.d', '/etc/authselect/system-auth', '/etc/runlevels', '/etc/security', '/root/.ssh', '/root/.ssh/authorized_keys', '/home/alice/.ssh', '/Users/bob/.ssh/authorized_keys']
const ALLOWED = ['/usr/local/bin/x', '/etc/nginx', '/etc/nginx/nginx.conf', '/etc/passwd.bak', '/var/log/app', '/srv/data', '/opt/app', '/home/alice/x', '/Users/bob/Documents', '/root/x', '/private/var/root/x', '/tmp/a', '/usrdata/x', '/etc/systemd/system/app.service', '/etc/netplan/a.yaml', '/root/.ssh/config', '/home/alice/.ssh/id_ed25519', '/home/alice/x/.ssh', '/srv/.ssh']

test('root로 지우지 않는 곳: 앱의 검사와 서버의 글이 같다', { skip: process.platform === 'win32' }, () => {
  const script = [`r=$1`, ...protectedLines(22), 'exit 0'].join('\n')
  const inShell = (path: string): boolean => spawnSync('/bin/sh', ['-c', script, 'sh', path], { env: { PATH: '/usr/bin:/bin' } }).status === 22
  for (const [paths, expected] of [[REFUSED, true], [ALLOWED, false]] as const) {
    for (const path of paths) assert.deepEqual([path, isProtected(path), inShell(path)], [path, expected, expected])
  }
})

// 쓰기를 모두 막고, rm도 echo로 바꿔서 돌린다
test('폴더 삭제의 글은 앱이 몰라도 root면(uid를 몰라도) 지우지 않는 곳을 스스로 본다', { skip: !existsSync('/usr/bin/sandbox-exec') }, () => {
  const bin = mkdtempSync(join(tmpdir(), 'idr-id-'))
  const script = removeScript('/usr', 'share', marks).script.replace(/\brm -rf\b/g, 'echo')
  const status = (id: string): number | null => {
    writeFileSync(join(bin, 'id'), `#!/bin/sh\n${id}\n`, { mode: 0o755 })
    return spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null"))', '/bin/sh', '-c', script], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: '/nonexistent' } }).status
  }
  try {
    assert.deepEqual([status('echo 0'), status('exit 1')], [OP_EXIT.protected, OP_EXIT.protected])
    assert.notEqual(status('echo 501'), OP_EXIT.protected)
  } finally {
    rmSync(bin, { recursive: true })
  }
})

test('관리자 통로의 훑는 글도 입력이 닫히면 자식까지 멈춘다', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'idr-stop-'))
  const file = join(dir, 'pid')
  const body = stoppable([`sh -c 'echo $$ > "${file}"; exec sleep 60'`], true).join('\n')
  const child = spawn('/bin/sh', [], { stdio: ['pipe', 'ignore', 'ignore'], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } })
  const ended = new Promise((resolve) => child.once('exit', resolve))
  child.stdin.write(rootInput('', body, true).slice(1))
  for (let i = 0; i < 500 && !(existsSync(file) && readFileSync(file, 'utf8').endsWith('\n')); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  const sleeping = Number(readFileSync(file, 'utf8'))
  child.stdin.end()
  await ended
  // 끝난 자식을 시스템이 거두기까지 잠깐 남아 보인다
  const alive = (): boolean => {
    try {
      return process.kill(sleeping, 0)
    } catch {
      return false
    }
  }
  for (let i = 0; i < 200 && alive(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(alive(), false)
  rmSync(dir, { recursive: true })
})

const boxed = !existsSync('/usr/bin/sandbox-exec')
/** 쓰기를 모두 막고 돌린다. rm은 echo로 */
const locked = (script: string, env: Record<string, string>): { status: number | null; out: string } => {
  const ran = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null"))', '/bin/sh', '-c', script.replace(/\brm -rf\b/g, 'echo')], { env: { PATH: '/usr/bin:/bin:/sbin', ...env } })
  return { status: ran.status, out: String(ran.stdout) }
}

test('로그인 폴더는 다른 이름(대소문자, /System/Volumes/Data)으로 골라도 지우지 않는다. .ssh와 열쇠 목록도', { skip: boxed }, () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'idr-home-')))
  const home = join(dir, 'home')
  mkdirSync(join(home, '.ssh'), { recursive: true })
  writeFileSync(join(home, '.ssh', 'authorized_keys'), 'k')
  writeFileSync(join(home, '.ssh', 'config'), 'c')
  mkdirSync(join(home, 'work'))
  try {
    const data = `/System/Volumes/Data${dir}`
    for (const [parent, name] of [[data, 'home'], [dir, 'HOME'], [`/System/Volumes/Data${join(dir, '..')}`, dir.split('/').at(-1)!]] as const) {
      assert.equal(locked(removeScript(parent, name, marks).script, { HOME: home }).status, OP_EXIT.protected, `${parent} ${name}`)
    }
    assert.equal(locked(removeScript(data + '/home', '.SSH', marks).script, { HOME: home }).status, OP_EXIT.protected)
    assert.notEqual(locked(removeScript(home, 'work', marks).script, { HOME: home }).status, OP_EXIT.protected)
    const paths = [`${data}/home`, join(dir, 'Home'), `${home}/.ssh`, `${data}/home/.ssh/authorized_keys`, `${home}/.ssh/config`, `${home}/work`]
    const out = locked(placeScript(paths, 0, marks).script, { HOME: home }).out
    assert.deepEqual([...out.matchAll(/^(home|deny) (\d+)$/gm)].map((found) => `${found[1]} ${found[2]}`), ['home 0', 'home 1', 'deny 2', 'deny 3'])
    // root의 목록도 다른 이름으로 비켜 가지 못한다
    const asRoot = locked(placeScript(['/System/Volumes/Data/private/etc/ssh', '/PRIVATE/etc/sudoers', `${home}/work`], 0, marks, { home }).script, {}).out
    assert.deepEqual([...asRoot.matchAll(/^(home|deny) (\d+)$/gm)].map((found) => `${found[1]} ${found[2]}`), ['deny 0', 'deny 1'])
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('root로 일하기 전에 링크를 풀어 진짜 경로를 찾는다. 남이 바꿀 수 있거나 남의 링크면 거절한다', { skip: process.platform === 'win32' }, () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'idr-link-')))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  mkdirSync(join(dir, 'real', 'inner'), { recursive: true })
  mkdirSync(join(dir, 'open', 'inner'), { recursive: true })
  chmodSync(join(dir, 'open'), 0o777)
  symlinkSync(join(dir, 'real'), join(dir, 'to-real'))
  symlinkSync('to-real/inner/..', join(dir, 'twice'))
  symlinkSync(join(dir, 'open', 'inner'), join(dir, 'to-open'))
  symlinkSync(join(dir, 'real'), join(dir, 'theirs'))
  // open 안의 링크를 거치면 그 링크는 남이 바꿀 수 있다
  symlinkSync(join(dir, 'real'), join(dir, 'open', 'hop'))
  symlinkSync(join(dir, 'open', 'hop'), join(dir, 'through'))
  // theirs만 남의 것으로 보이게
  writeFileSync(join(bin, 'ls'), `#!/bin/sh\nfor last; do :; done\nif [ "$last" = '${join(dir, 'theirs')}' ]; then echo 'lrwxr-xr-x 1 4242 0 1 Jan 1 00:00 x'; else exec /bin/ls "$@"; fi\n`, { mode: 0o755 })
  const resolve = (path: string): [number | null, string] => {
    const ran = spawnSync('/bin/sh', ['-c', resolveScript(path, marks, { uid: process.getuid!() }, 'x').script], { env: { PATH: `${bin}:/usr/bin:/bin` } })
    return [ran.status, String(ran.stdout)]
  }
  try {
    for (const via of ['real', 'to-real', 'twice']) assert.deepEqual(resolve(join(dir, via, 'x')), [0, `start\n${join(dir, 'real')}/\ndone\n`], via)
    // 마지막 링크는 따라가지 않는다
    assert.deepEqual(resolve(join(dir, 'to-open')), [0, `start\n${dir}/\ndone\n`])
    for (const via of ['open/inner', 'to-open', 'theirs', 'through']) assert.equal(resolve(join(dir, via, 'x'))[0], SAVE_EXIT.unsafeFolder, via)
    assert.equal(resolve(join(dir, 'none', 'x'))[0], RESOLVE_GONE)
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('덮어쓸 새 내용이 링크로 바뀌어 있으면 따라가지 않는다', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'idr-swap-'))
  writeFileSync(join(dir, 'secret'), 's')
  writeFileSync(join(dir, 'dest'), 'old')
  writeFileSync(join(dir, 'source'), 'x')
  mkdirSync(join(dir, 'temp'), { mode: 0o700 })
  symlinkSync(join(dir, 'secret'), join(dir, 'temp', 'item'))
  writeFileSync(join(dir, 'temp', 'spare'), '')
  try {
    assert.equal(run(sumsScript(join(dir, 'source'), join(dir, 'temp', 'item'), join(dir, 'dest'), marks).script), OP_EXIT.notFile)
    const over = overwriteScript({ temp: './item', target: join(dir, 'dest'), backup: './spare', within: join(dir, 'temp'), expected: '1 1', next: '1 1' }, marks)
    assert.equal(run(over.script), SAVE_EXIT.noTemp)
    assert.equal(readFileSync(join(dir, 'dest'), 'utf8'), 'old')
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('많이 골라도 글 하나는 인자 상한을 넘지 않고, 기록에는 앞의 몇 개만 남는다', () => {
  const paths = Array.from({ length: 500 }, (_, i) => `/srv/${'가'.repeat(24)}${i}`)
  const parts = batches(paths)
  assert.deepEqual(parts.flatMap((part) => part.paths), paths)
  for (const part of parts) {
    assert.equal(paths[part.first], part.paths[0])
    for (const made of [placeScript(part.paths, part.first, marks, { home: '/root' }), accessScript(part.paths, marks)]) assert.ok(stdinScriptLine(made.script).length < 128 * 1024, `${stdinScriptLine(made.script).length}`)
  }
  const made = accessScript(paths.slice(0, 20), marks)
  assert.match(made.logged!, /# 외 17개/)
  assert.ok(!made.logged!.includes(paths[3]!))
})

// /proc이 없는 곳에서도 돌게 가짜 /proc을 본다
test('멈출 자식은 status의 PPid로 본다. 이름에 줄바꿈을 넣어 자식인 척해도 넘어가지 않는다', { skip: process.platform === 'win32' }, () => {
  const proc = mkdtempSync(join(tmpdir(), 'idr-proc-'))
  const made = (pid: string, status: string): void => (mkdirSync(join(proc, pid)), writeFileSync(join(proc, pid, 'status'), status))
  mkdirSync(join(proc, 'self'))
  writeFileSync(join(proc, 'self', 'stat'), '')
  made('12', 'Name:\tsh\nState:\tS\nPPid:\t5\n')
  // 커널은 status의 이름에 든 줄바꿈을 \n 두 글자로 적는다
  made('13', 'Name:\tx) S 5 \\nPPid:\\t5\nPPid:\t1\n')
  const lines = stoppable([], true)
  const kids = lines.slice(lines.indexOf('kids() {'), lines.indexOf('stop_tree() {')).join('\n').replaceAll('/proc', proc)
  try {
    assert.equal(String(spawnSync('/bin/sh', ['-c', `${kids}\nkids 5`]).stdout), '12\n')
  } finally {
    rmSync(proc, { recursive: true })
  }
})

test('임시 폴더: 내 것인지 보고, root일 때만 나만 들어가는지까지 본다', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'idr-mine-'))
  const status = (mode: number, root: boolean): number | null => (chmodSync(dir, mode), spawnSync('/bin/sh', ['-c', [...onlyMine('exit 7', root), 'exit 0'].join('\n')], { cwd: dir }).status)
  try {
    assert.deepEqual([0o700, 0o755, 0o770, 0o701].map((mode) => [status(mode, true), status(mode, false)]), [[0, 0], [7, 0], [7, 0], [7, 0]])
    // 남의 폴더
    if (process.getuid!() !== 0) assert.equal(spawnSync('/bin/sh', ['-c', [...onlyMine('exit 7', false), 'exit 0'].join('\n')], { cwd: '/' }).status, 7)
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('들어갈 수 없는 폴더는 어디인지 볼 수 없어 지우지 않는다', { skip: boxed || process.getuid?.() === 0 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'idr-shut-'))
  mkdirSync(join(dir, 'shut'), { mode: 0o000 })
  try {
    assert.equal(locked(removeScript(dir, 'shut', marks).script, { HOME: '/nonexistent' }).status, OP_EXIT.noFolder)
  } finally {
    chmodSync(join(dir, 'shut'), 0o700)
    rmSync(dir, { recursive: true })
  }
})

test('같은 폴더의 것을 한 번에 물어도, 남이 쓸 수 있는 sticky 폴더에서는 이름마다 주인을 본다', { skip: process.platform === 'win32' }, () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'idr-sticky-')))
  const bin = join(dir, 'bin')
  const shared = join(dir, 'shared')
  mkdirSync(bin)
  mkdirSync(shared)
  chmodSync(shared, 0o1777)
  for (const name of ['mine', 'also', 'theirs']) writeFileSync(join(shared, name), 'x')
  // theirs만 남의 것으로 보이게
  writeFileSync(join(bin, 'ls'), `#!/bin/sh\nfor last; do :; done\nif [ "$last" = '${join(shared, 'theirs')}' ]; then echo '-rw-r--r-- 1 4242 0 1 Jan 1 00:00 x'; else exec /bin/ls "$@"; fi\n`, { mode: 0o755 })
  const status = (siblings: string[]): number | null =>
    spawnSync('/bin/sh', ['-c', resolveScript(join(shared, 'mine'), marks, { uid: process.getuid!() }, 'x', siblings).script], { env: { PATH: `${bin}:/usr/bin:/bin` } }).status
  try {
    assert.deepEqual([status([]), status(['also', 'gone']), status(['also', 'theirs'])], [0, 0, SAVE_EXIT.unsafeFolder])
  } finally {
    rmSync(dir, { recursive: true })
  }
})

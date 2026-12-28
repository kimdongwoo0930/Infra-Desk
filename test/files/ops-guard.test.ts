// 지우는 글이 스스로 막는지. rm은 글에서 echo로 바꿔서 돌려 잘못돼도 아무것도 지우지 않는다
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rootInput } from '../../src/main/commands/files/common/admin'
import { stoppable } from '../../src/main/commands/files/common/stoppable'
import { discardScript, OP_EXIT, removeScript } from '../../src/main/commands/files/common/ops'
import { isProtected, protectedLines } from '../../src/main/commands/files/common/protected'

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

const REFUSED = ['/usr', '/usr/bin/env', '/usr/local', '/lib64', '/libexec/x', '/boot/grub', '/proc/1', '/private/var/db/x', '/private', '/private/var', '/private/etc', '/etc/passwd', '/etc/ssh/sshd_config', '/private/etc/sudoers.d/a', '/ETC/Shadow', '/System/Library', '/home/alice', '/Users/bob', '/root', '/private/var/root']
const ALLOWED = ['/usr/local/bin/x', '/etc/nginx', '/etc/nginx/nginx.conf', '/etc/passwd.bak', '/var/log/app', '/srv/data', '/opt/app', '/home/alice/x', '/Users/bob/Documents', '/root/x', '/private/var/root/x', '/tmp/a', '/usrdata/x']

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
  assert.throws(() => process.kill(sleeping, 0))
  rmSync(dir, { recursive: true })
})

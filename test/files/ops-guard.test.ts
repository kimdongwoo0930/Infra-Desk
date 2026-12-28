// 지우는 글이 스스로 막는지. rm은 글에서 echo로 바꿔서 돌려 잘못돼도 아무것도 지우지 않는다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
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

// 지우는 글이 스스로 막는지. rm은 글에서 echo로 바꿔서 돌려 잘못돼도 아무것도 지우지 않는다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { discardScript, OP_EXIT, removeScript } from '../../src/main/commands/files/common/ops'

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

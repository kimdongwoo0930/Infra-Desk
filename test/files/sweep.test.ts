// root의 손으로 치우는 글. 임시 폴더에서만. 여기서는 '나'가 root 노릇이다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sweepScript, type Sweep } from '../../src/main/commands/files/common/sweep'
import { tempDir } from '../helpers/temp'

const skip = process.platform === 'win32' || process.getuid?.() === 0
const marks = { start: 'start-mark', done: 'done-mark' }

const sweep = (how: Omit<Sweep, 'uid'>): boolean =>
  spawnSync('/bin/sh', ['-c', sweepScript({ ...how, uid: process.getuid!() }, marks).script], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }).stdout.includes(`${marks.done}\n`)

/** perm의 폴더와 그 안의 파일들 */
function folder(at: string, perm: number, ...names: string[]): string {
  mkdirSync(at)
  for (const name of names) writeFileSync(join(at, name), name)
  chmodSync(at, perm)
  return at
}

test('나만 들어가는 폴더에서 상대 이름으로 지우고 폴더를 지운다. 비지 않으면 남긴다', { skip }, () => {
  const box = realpathSync(tempDir())
  const mine = folder(join(box, 'mine'), 0o700, 'run')
  assert.equal(sweep({ folder: mine, names: ['run'], remove: true, own: true }), true)
  assert.equal(existsSync(mine), false)
  const full = folder(join(box, 'full'), 0o700, 'run', 'kept')
  assert.equal(sweep({ folder: full, names: ['run'], remove: true, own: true }), false)
  assert.deepEqual([existsSync(join(full, 'run')), existsSync(join(full, 'kept'))], [false, true])
  assert.equal(sweep({ folder: join(box, 'gone'), names: ['run'], remove: true, own: true }), true)
})

test('바꿔치기한 링크 너머가 나만 들어가는 폴더가 아니면 아무것도 지우지 않는다', { skip }, () => {
  const box = realpathSync(tempDir())
  const victim = folder(join(box, 'victim'), 0o755, 'run')
  symlinkSync(victim, join(box, 'swapped'))
  assert.equal(sweep({ folder: join(box, 'swapped'), names: ['run'], remove: true, own: true }), false)
  assert.equal(existsSync(join(victim, 'run')), true)
})

test('우리 이름이 다른 나만 들어가는 폴더를 가리키는 링크로 바뀌었으면 아무것도 지우지 않는다', { skip }, () => {
  const box = realpathSync(tempDir())
  const victim = folder(join(box, 'root-only'), 0o700, 'run')
  symlinkSync(victim, join(box, 'ours'))
  assert.equal(sweep({ folder: join(box, 'ours'), names: ['run'], remove: true, own: true }), false)
  assert.equal(existsSync(join(victim, 'run')), true)
})

test('올린 곳의 임시 파일: 남이 쓸 수 있는 폴더에서는 지우지 않는다', { skip }, () => {
  const box = realpathSync(tempDir())
  const closed = folder(join(box, 'closed'), 0o755, 'temp')
  assert.equal(sweep({ folder: closed, names: ['temp'], own: false }), true)
  assert.equal(existsSync(join(closed, 'temp')), false)
  const open = folder(join(box, 'open'), 0o777, 'temp')
  symlinkSync(open, join(box, 'link'))
  assert.equal(sweep({ folder: join(box, 'link'), names: ['temp'], own: false }), false)
  assert.equal(existsSync(join(open, 'temp')), true)
})

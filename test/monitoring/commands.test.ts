// 명령의 글은 고정된 읽기이고, 리눅스의 디스크 글은 이상한 이름과 네트워크 마운트에도 어긋나지 않는다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fastCommand, slowCommand } from '../../src/main/commands/monitoring'
import { MOUNTINFO } from '../../src/main/commands/monitoring/linux/slow'
import { parseLinuxDisks } from '../../src/main/monitoring/parseDisks'
import { tempDir } from '../helpers/temp'

test('고정된 한 줄의 읽기. 서버에서 기다리지 않는다', () => {
  for (const command of [true, false].flatMap((mac) => [fastCommand(mac), slowCommand(mac)])) {
    assert.deepEqual([command.requester, command.risk], ['app', 'read'])
    assert.match(command.text, /^\/bin\/sh -c '[^'\\!\n]+'$/, command.text)
    assert.doesNotMatch(command.text, /\bsleep\b/)
  }
  // df는 마운트를 모두 stat해서 멈춘 NFS에 매달린다
  assert.doesNotMatch(slowCommand(false).text, /\bdf\b/)
})

test('가짜 mountinfo와 stat으로: 네트워크 마운트와 그 아래, 읽기 전용, 또 붙인 것, 파일은 건드리지 않는다', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir()
  const m = join(dir, 'm')
  const plain = ['data', 'with space', '한글 폴더', 'pct%s%%x', 'line\nbreak', 'back\\slash', 'star*']
  for (const name of [...plain, 'nfsroot/inner', 'later/disk', 'bind']) mkdirSync(join(m, name), { recursive: true })
  writeFileSync(join(m, 'file'), 'x')
  mkdirSync(join(dir, 'bin'))
  const asked = join(dir, 'asked')
  // stat의 마지막 인자를 적는다. 진짜 stat -f는 리눅스의 것이라 쓰지 않는다
  writeFileSync(join(dir, 'bin/stat'), `#!/bin/sh\nfor last; do :; done\nprintf '%s\\0' "$last" >> '${asked}'\necho '4096 4096 1000 400 300 100 40'\n`)
  chmodSync(join(dir, 'bin/stat'), 0o755)
  const escaped = (text: string): string => text.replace(/[ \t\n\\]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)
  const line = (dev: string, mount: string, type: string, options = 'rw,relatime'): string => `1 1 ${dev} / ${escaped(mount)} ${options} shared:1 - ${type} src rw`
  writeFileSync(
    join(dir, 'mountinfo'),
    [
      line('8:1', '/', 'ext4'),
      ...plain.map((name, i) => line(`8:${10 + i}`, join(m, name), 'xfs')),
      line('8:10', join(m, 'bind'), 'xfs'),
      line('0:5', join(m, 'nfsroot'), 'nfs4'),
      line('8:40', join(m, 'nfsroot/inner'), 'ext4'),
      line('8:41', join(m, 'later/disk'), 'ext4'),
      line('0:6', join(m, 'later'), 'fuse.sshfs'),
      line('8:42', join(m, 'file'), 'ext4'),
      line('0:7', '/proc', 'proc'),
      line('0:8', '/tmp', 'tmpfs'),
      line('0:9', '/var', 'overlay'),
      line('8:43', '/usr', 'ext4', 'ro,relatime'),
      line('7:0', '/bin', 'squashfs', 'ro')
    ].join('\n') + '\n'
  )
  const text = slowCommand(false).text.replaceAll(MOUNTINFO, join(dir, 'mountinfo'))
  const expected = ['/', ...plain.map((name) => join(m, name))]
  for (const shell of ['/bin/sh', '/bin/dash', '/bin/bash', '/bin/zsh', '/bin/csh'].filter(existsSync)) {
    writeFileSync(asked, '')
    const out = execFileSync(shell, ['-c', text], { encoding: 'utf8', cwd: dir, env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin` } })
    assert.deepEqual(readFileSync(asked, 'utf8').split('\0').slice(0, -1), expected, shell)
    // 보이는 이름에서는 줄바꿈이 빠진다
    assert.deepEqual(parseLinuxDisks(out)!.map((d) => d.mount), expected.map((path) => path.replace('\n', '')), shell)
  }
})

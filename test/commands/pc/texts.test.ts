// 명령 글을 그대로 적어 둔다. 자리를 옮겨도 한 글자도 바뀌지 않아야 한다
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { test } from 'node:test'
import { convertCommand, forgetCommand, lockCommand, pc, rewriteTodo, STATUS_ARGS } from '../../../src/main/commands/pc'
import { tailscaleCandidates } from '../../../src/main/importFrom/tailscale/read'
import { readSshConfig } from '../../../src/main/importFrom/sshConfig/read'
import { usePlatform } from '../../../src/main/system/platform'
import { tempDir } from '../../helpers/temp'

const on = (name: string, run: () => void): void => {
  const back = usePlatform(name, { path: posix })
  try {
    run()
  } finally {
    back()
  }
}

test('키 파일 명령: 맥과 리눅스', () => {
  for (const name of ['darwin', 'linux']) {
    on(name, () => {
      assert.equal(lockCommand("/k/a b'c"), `chmod 600 '/k/a b'\\''c'`)
      assert.equal(convertCommand('/k/id'), `chmod 600 '/k/id' && ssh-keygen -p -f '/k/id'`)
      assert.equal(convertCommand('/k/id', '-m pem '), `chmod 600 '/k/id' && ssh-keygen -p -m pem -f '/k/id'`)
      assert.equal(lockCommand('/k/a\nb'), undefined)
      assert.equal(convertCommand('/k/a\u202eb'), undefined)
    })
  }
})

test('키 파일 명령: Windows', () =>
  on('win32', () => {
    assert.equal(lockCommand('C:\\k\\id'), undefined)
    assert.equal(convertCommand('C:\\k\\a b'), 'ssh-keygen -p -f "C:\\k\\a b"')
    assert.equal(convertCommand('C:\\k\\id', '-m pem '), 'ssh-keygen -p -m pem -f "C:\\k\\id"')
    for (const bad of ['a"b', 'a%b', 'a$b', 'a`b', 'a\nb']) assert.equal(convertCommand(bad), undefined, bad)
  }))

test('바꾸는 방법 안내', () => {
  assert.equal(rewriteTodo('X'), '이 명령은 키 파일을 고쳐 써요. 먼저 파일을 복사해 두고 X 를 실행해 주세요')
  assert.equal(rewriteTodo(undefined), '이 명령은 키 파일을 고쳐 써요. 먼저 파일을 복사해 두고 ssh-keygen -p -f 파일 를 실행해 주세요')
})

test('known_hosts에서 지우기', () => {
  assert.equal(forgetCommand('Box.Example.com', 22, 'mac'), 'ssh-keygen -R box.example.com')
  assert.equal(forgetCommand('box', 2222, 'mac'), "ssh-keygen -R '[box]:2222'")
  assert.equal(forgetCommand('box', 2222, 'linux'), "ssh-keygen -R '[box]:2222'")
  assert.equal(forgetCommand('box', 2222, 'windows'), 'ssh-keygen -R "[box]:2222"')
  assert.equal(forgetCommand('a;b', 22, 'mac'), undefined)
})

test('tailscale을 찾는 자리', () => {
  on('darwin', () => assert.deepEqual(tailscaleCandidates({}), ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']))
  on('linux', () => assert.deepEqual(tailscaleCandidates({}), ['/usr/bin/tailscale']))
  on('win32', () => assert.deepEqual(tailscaleCandidates({ ProgramFiles: '/P' }), ['/P/Tailscale/tailscale.exe']))
  assert.equal(pc('mac').tailscale.app({}, posix.join), '/Applications/Tailscale.app')
  assert.equal(pc('linux').tailscale.app({}, posix.join), null)
  assert.equal(pc('windows').tailscale.app({ ProgramFiles: '/P' }, posix.join), '/P/Tailscale/tailscale-ipn.exe')
  assert.deepEqual(STATUS_ARGS, ['status', '--json'])
})

test('화면에 넘기는 명령: Tailscale 켜기와 ssh config 권한', () => {
  for (const os of ['mac', 'linux'] as const) {
    assert.equal(pc(os).tailscale.upCommand, 'sudo tailscale up')
    assert.equal(pc(os).keys.lockSshConfig, 'chmod 600 ~/.ssh/config')
  }
  assert.equal(pc('windows').tailscale.upCommand, undefined)
  assert.equal(pc('windows').keys.lockSshConfig, undefined)
})

test('ssh config를 읽지 못하면 실패에 명령을 함께 싣는다', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const home = tempDir()
  mkdirSync(join(home, '.ssh'), { mode: 0o700 })
  writeFileSync(join(home, '.ssh', 'config'), 'Host a\n', { mode: 0o000 })
  const read = () => readSshConfig({ home, env: {}, localUser: 'me' })
  const failed = await read()
  assert.ok(!failed.ok && failed.code === 'denied')
  assert.equal(failed.command, 'chmod 600 ~/.ssh/config')
  const back = usePlatform('win32', { path: posix })
  try {
    const onWindows = await read()
    assert.ok(!onWindows.ok && onWindows.command === undefined)
  } finally {
    back()
  }
})

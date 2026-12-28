// 저장의 명령이 로그인 셸에 상관없이 같은 일을 하는지: 이 PC에 있는 셸에 sshd가 주는 모양 그대로(-c) 넘겨 본다.
// cksum의 값은 진짜 cksum과 견준다
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { adminScript } from '../../src/main/commands/files/common/admin'
import { createScript, overwriteScript, SAVE_EXIT } from '../../src/main/commands/files/common/save'
import { scriptLine, stdinScriptLine } from '../../src/main/commands/run'
import { cksum } from '../../src/main/ssh/files/cksum'
import { fakeSudo } from '../helpers/fake-sudo'
import { tempDir } from '../helpers/temp'

const windows = process.platform === 'win32'
const MARKS = { start: 'mark-start', done: 'mark-done' }
const shells = ['/bin/sh', '/bin/bash', '/bin/dash', '/bin/zsh', '/bin/ksh', '/bin/csh', '/bin/tcsh', '/usr/bin/fish', '/opt/homebrew/bin/fish'].filter((path) => existsSync(path))

test('cksum의 값이 진짜 cksum과 같다', { skip: windows }, () => {
  const samples = [Buffer.alloc(0), Buffer.from('a'), Buffer.from('port=80\n'), Buffer.from('한글\r\n'), Buffer.alloc(255, 0xff), Buffer.alloc(256, 1), Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 251))]
  for (const sample of samples) assert.equal(cksum(sample), execFileSync('cksum', [], { input: sample }).toString().trim(), String(sample.length))
})

test('이름에 무엇이 들었든 그 파일에만 쓰고, 이름의 글은 돌지 않는다', { skip: windows }, (t) => {
  const names = ['notes\ntouch pwned\n#', 'a b', "it's", 'say "hi"', '$(touch pwned)', '`touch pwned`', 'bang!history', 'back\\slash\\n', '100%s%d', '한글 설정', "';touch pwned;'", '-rf', 'a'.repeat(200)]
  t.diagnostic(shells.join(' '))
  for (const shell of shells) {
    const root = tempDir()
    const folder = join(root, "dir ' \n x")
    mkdirSync(folder)
    const temp = join(root, 'infradesk-temp')
    const backup = join(root, 'infradesk-backup')
    const over = (target: string, seen: string) => overwriteScript({ temp, target, backup, expected: cksum(Buffer.from(seen)), next: cksum(Buffer.from('new\n')) }, MARKS)
    const run = (script: string) => spawnSync(shell, ['-c', scriptLine(script)], { cwd: root, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin' } })
    for (const name of names) {
      const target = join(folder, name)
      writeFileSync(target, 'old\n', { mode: 0o640 })
      writeFileSync(temp, 'new\n')
      const inode = statSync(target).ino
      const ran = run(over(target, 'old\n').script)
      assert.equal(ran.status, 0, `${shell} ${JSON.stringify(name)}: ${ran.stderr}`)
      assert.equal(ran.stdout, `mark-start\nmark-done ${cksum(Buffer.from('new\n'))}\n`, shell)
      assert.deepEqual([readFileSync(target, 'utf8'), statSync(target).ino, statSync(target).mode & 0o777], ['new\n', inode, 0o640])
      assert.deepEqual([existsSync(temp), existsSync(backup)], [false, false], shell)
      writeFileSync(temp, 'new\n')
      // 본 것과 다르면 손대지 않는다
      assert.equal(run(over(target, 'old\n').script).status, SAVE_EXIT.changed, shell)
      // 있는 것은 새로 만들지 않는다
      assert.equal(run(createScript(temp, target, 0o600, cksum(Buffer.from('new\n')), MARKS).script).status, SAVE_EXIT.target, shell)
      rmSync(target)
      assert.equal(run(over(target, 'new\n').script).status, SAVE_EXIT.target, shell)
      writeFileSync(temp, 'new\n')
      const made = run(createScript(temp, target, 0o600, cksum(Buffer.from('new\n')), MARKS).script)
      assert.deepEqual([made.status, made.stdout], [0, `mark-start\nmark-done ${cksum(Buffer.from('new\n'))}\n`], shell)
      assert.deepEqual([readFileSync(target, 'utf8'), statSync(target).mode & 0o777], ['new\n', 0o600])
    }
    rmSync(temp, { force: true })
    assert.equal(run(over(join(folder, names[1]!), 'new\n').script).status, SAVE_EXIT.noTemp, shell)
    assert.ok(!existsSync(join(root, 'pwned')) && !existsSync(join(folder, 'pwned')), shell)
  }
})

// sudo에 보내는 글: 로그인 셸을 거쳐도 표준 입력이 sudo까지 남아야 하고, 비밀번호 뒤의 입력은 명령에 닿지 않아야 한다
test('관리자 글은 어느 로그인 셸에서도 비밀번호를 읽고, 남은 입력은 다음 명령에 흘리지 않는다', { skip: windows }, () => {
  for (const shell of shells) {
    const root = tempDir()
    const sudo = fakeSudo('password', `p ss"w'rd $HOME \`x\``)
    const marks = { prompt: 'ask-mark:', started: 'go-mark' }
    const script = adminScript(sudo.path, marks, { label: '', script: `printf '[%s]' "$(cat)"\n`, requester: 'user', risk: 'read' }).script
    const ran = spawnSync(shell, ['-c', stdinScriptLine(script)], { cwd: root, input: `${sudo.password}\nleft over\n`, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin' } })
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, 'go-mark[]', 'ask-mark:'], `${shell}: ${ran.stderr}`)
    assert.deepEqual(sudo.received(), [sudo.password], shell)
  }
})

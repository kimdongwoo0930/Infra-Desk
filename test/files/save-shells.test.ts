// 저장의 명령이 로그인 셸에 상관없이 같은 일을 하는지: 이 PC에 있는 셸에 sshd가 주는 모양 그대로(-c) 넘겨 본다.
// cksum의 값은 진짜 cksum과 견준다
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { adminScript, probeScript, rootInput } from '../../src/main/commands/files/common/admin'
import { shQuoted } from '../../src/main/commands/quote'
import { guardScript, overwriteScript, SAVE_EXIT } from '../../src/main/commands/files/common/save'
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
    /** 앱이 SFTP로 먼저 만들어 두는 빈 자리 */
    const reserve = (file: string): void => writeFileSync(file, '', { mode: 0o600 })
    const over = (target: string, seen: string) => overwriteScript({ temp, target, backup, expected: cksum(Buffer.from(seen)), next: cksum(Buffer.from('new\n')) }, MARKS)
    const run = (script: string) => (reserve(backup), spawnSync(shell, ['-c', scriptLine(script)], { cwd: root, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin' } }))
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
      rmSync(target)
      assert.equal(run(over(target, 'new\n').script).status, SAVE_EXIT.target, shell)
      // root로 새로 만들기 전에 보는 글도 이름에 상관없이 돈다
      const guarded = run(guardScript(target, MARKS, { uid: process.getuid!() }).script)
      assert.ok(guarded.status === 0 ? guarded.stdout === 'mark-start\nmark-done\n' : guarded.status === SAVE_EXIT.unsafeFolder, `${shell}: ${guarded.status} ${guarded.stderr}`)
    }
    rmSync(temp, { force: true })
    assert.equal(run(over(join(folder, names[1]!), 'new\n').script).status, SAVE_EXIT.noTemp, shell)
    assert.ok(!existsSync(join(root, 'pwned')) && !existsSync(join(folder, 'pwned')), shell)
  }
})

// sudo에 보내는 글: 로그인 셸을 거쳐도 표준 입력이 sudo까지 남아야 하고, 비밀번호 뒤의 글은 root의 셸이 읽는다
test('관리자 글은 어느 로그인 셸에서도 비밀번호를 읽고, sudo의 인자에는 없고, 반만 오면 돌지 않는다', { skip: windows }, () => {
  for (const shell of shells) {
    const root = tempDir()
    const sudo = fakeSudo('password', `p ss"w'rd $HOME \`x\``)
    const marks = { prompt: 'ask-mark:', started: 'go-mark' }
    const body = `touch ran; printf '[%s]' "$(cat)"\n`
    const script = adminScript(sudo.path, marks, { label: '', script: body, requester: 'user', risk: 'read' }).script
    assert.ok(!script.includes('touch ran'), script)
    const run = (input: string) => spawnSync(shell, ['-c', stdinScriptLine(script)], { cwd: root, input: `${sudo.password}\n${input}`, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin' } })
    const cut = run(rootInput(marks.started, body).slice(0, -`${marks.started}-end\n`.length))
    assert.notEqual(cut.status, 0, shell)
    assert.deepEqual([cut.stdout, existsSync(join(root, 'ran'))], ['go-mark', false], shell)
    // 안의 cat은 남은 글을 먹지 않는다
    const ran = run(rootInput(marks.started, body))
    assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, 'go-mark[]', 'ask-mark:'], `${shell}: ${ran.stderr}`)
    assert.deepEqual(sudo.received(), [sudo.password, sudo.password], shell)
  }
})

// 서버가 SHELLOPTS=xtrace를 주면 셸이 도는 글을 stderr에 찍는다
test('xtrace를 켠 서버에서도 물음이 stderr에 찍히지 않고, 묻지 않은 sudo에 간 비밀번호는 명령으로 돌지 않는다', { skip: windows }, () => {
  for (const shell of shells) {
    const root = tempDir()
    const sudo = fakeSudo('nopasswd', 'pw')
    const marks = { prompt: 'infradesk-ask-0123456789abcdef:', started: 'go-mark' }
    const body = 'printf done\n'
    const script = adminScript(sudo.path, marks, { label: '', script: body, requester: 'user', risk: 'read' }).script
    const ran = spawnSync(shell, ['-c', stdinScriptLine(script)], { cwd: root, input: `touch leaked\n${rootInput(marks.started, body)}`, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin', SHELLOPTS: 'xtrace' } })
    assert.deepEqual([ran.status, ran.stdout, existsSync(join(root, 'leaked'))], [0, 'go-markdone', false], `${shell}: ${ran.stderr}`)
    assert.ok(!ran.stderr.includes(marks.prompt), `${shell}: ${ran.stderr}`)
  }
})

// 셸이 글을 표준 입력에서 읽어 돌면 끝 줄 뒤의 줄도 돈다. 맥의 bash 3.2는 그때 3을 닫으면 죽는다
test('root의 글을 도는 셸의 표준 입력은 글이 아니다. 끝 줄 뒤의 것은 돌지 않고, 이름의 특이한 글자는 그대로다', { skip: windows }, () => {
  for (const shell of shells) {
    for (const open of [false, true]) {
      const root = tempDir()
      const sudo = fakeSudo('nopasswd', 'pw')
      const odd = 'a\x01b\x7fc\\d  e\t\r\n"q" $(touch leaked) 한글 go-mark '
      const body = `${open ? 'exec 3<&-\n' : ''}printf '%s' ${shQuoted(odd)}\n`
      const script = adminScript(sudo.path, { prompt: 'ask-mark:', started: 'go-mark' }, { label: '', script: body, requester: 'user', risk: 'read' }).script
      const ran = spawnSync(shell, ['-c', stdinScriptLine(script)], { cwd: root, input: `${rootInput('go-mark', body, open)}touch leaked\n`, encoding: 'utf8', env: { HOME: root, PATH: '/usr/bin:/bin', SHELLOPTS: 'allexport' } })
      assert.deepEqual([ran.status, ran.stdout, existsSync(join(root, 'leaked'))], [0, `go-mark${odd}`, false], `${shell} ${open}: ${ran.stderr}`)
    }
  }
})

// 맥의 /bin/sh(bash 3.2)는 EUC-KR에서 '이'의 마지막 바이트와 닫는 따옴표를 한 글자로 읽는다. 따옴표가 풀리면 다음 이름이 명령이 된다
test('서버의 로케일이 EUC-KR이어도 이름이 명령이 되지 않는다. 일반 글과 관리자 글 모두', { skip: windows }, () => {
  const names = ['이', ' ; echo PWNED #']
  const body = `${names.map((name, index) => `n${index}=${shQuoted(name)}`).join('\n')}\nprintf '[%s][%s]' "$n0" "$n1"\n`
  const expected = `[${names.join('][')}]`
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'ko_KR.eucKR' }
  for (const shell of shells) {
    for (const line of [scriptLine(body), stdinScriptLine(body)]) {
      const ran = spawnSync(shell, ['-c', line], { encoding: 'utf8', env: { ...env, HOME: tempDir() } })
      assert.equal(ran.stdout, expected, `${shell}: ${ran.stderr}`)
    }
    const sudo = fakeSudo('nopasswd', 'pw')
    const script = adminScript(sudo.path, { prompt: 'ask-mark:', started: 'go-mark' }, { label: '', script: body, requester: 'user', risk: 'read' }).script
    const ran = spawnSync(shell, ['-c', stdinScriptLine(script)], { input: rootInput('go-mark', body), encoding: 'utf8', env: { ...env, HOME: tempDir() } })
    assert.equal(ran.stdout, `go-mark${expected}`, `${shell} root: ${ran.stderr}`)
  }
})

// 서버의 환경에 같은 이름의 변수가 export돼 있으면 모은 글이 자식의 환경에 실린다
test('관리자 글을 모으는 변수는 서버가 export해 둬도 자식에게 넘어가지 않는다', { skip: windows }, () => {
  for (const shell of shells) {
    const sudo = fakeSudo('nopasswd', 'pw')
    const body = `env | grep -c '^idr_'\n`
    const script = adminScript(sudo.path, { prompt: 'ask-mark:', started: 'go-mark' }, { label: '', script: body, requester: 'user', risk: 'read' }).script
    const ran = spawnSync(shell, ['-c', stdinScriptLine(script)], { input: rootInput('go-mark', body), encoding: 'utf8', env: { HOME: tempDir(), PATH: '/usr/bin:/bin', idr_on: '', idr_ok: '', idr_s: '', idr_l: '' } })
    assert.equal(ran.stdout, 'go-mark0\n', `${shell}: ${ran.stderr}`)
  }
})

test('관리자 글은 아무리 길어도 sudo의 인자에 싣지 않는다', { skip: windows }, () => {
  const root = tempDir()
  const sudo = fakeSudo('password', 'pw')
  const long = 'x'.repeat(2_000_000)
  const body = `long='${long}'; printf '%s' "${'$'}{#long}"\n`
  const script = adminScript(sudo.path, { prompt: 'ask-mark:', started: 'go-mark' }, { label: '', script: body, requester: 'user', risk: 'read' }).script
  assert.ok(script.length < 600, String(script.length))
  const ran = spawnSync('/bin/sh', ['-c', stdinScriptLine(script)], { cwd: root, input: `pw\n${rootInput('go-mark', body)}`, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
  assert.deepEqual([ran.status, ran.stdout], [0, `go-mark${long.length}`], ran.stderr)
})

// 글을 보기만 한다. 돌리면 이 컴퓨터의 진짜 sudo가 불린다
test('이름이 sudo면 정한 자리에서 먼저 찾고, 절대 경로를 받으면 그것만 쓴다', () => {
  const made = (sudo: string): string[] => [probeScript(sudo).script, adminScript(sudo, { prompt: 'p', started: 's' }, { label: '', script: ':', requester: 'user', risk: 'read' }).script]
  for (const script of made('sudo')) assert.match(script, /^for f in \/usr\/bin\/sudo \/run\/wrappers\/bin\/sudo \/usr\/local\/bin\/sudo; do$/m)
  for (const script of made('/tmp/fake/sudo')) assert.ok(!script.includes('/usr/bin/sudo') && !script.includes('"$s"') && script.includes('/tmp/fake/sudo'), script)
})

// 남이 사본이나 임시 자리의 이름을 알고 FIFO를 먼저 만들어도 내용이 흘러가지 않는다. 열지 않고 그만둔다
test('사본이나 임시 자리가 앱이 만든 보통 파일이 아니면 쓰지 않는다', { skip: windows }, () => {
  const root = tempDir()
  const [temp, target, side] = ['infradesk-temp', 'conf', 'infradesk-side'].map((name) => join(root, name)) as [string, string, string]
  const sum = (text: string): string => cksum(Buffer.from(text))
  const run = (script: string) => spawnSync('/bin/sh', ['-c', script], { timeout: 10_000, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
  writeFileSync(temp, 'new\n')
  writeFileSync(target, 'old\n')
  for (const plant of [() => execFileSync('mkfifo', [side]), () => symlinkSync(join(root, 'elsewhere'), side), () => {}]) {
    rmSync(side, { force: true })
    plant()
    const over = run(overwriteScript({ temp, target, backup: side, expected: sum('old\n'), next: sum('new\n') }, MARKS).script)
    assert.deepEqual([over.status, readFileSync(target, 'utf8')], [SAVE_EXIT.noBackup, 'old\n'])
  }
})

test('아주 긴 경로도 로그인 셸에 주는 글이 인자 상한을 넘지 않는다', () => {
  const long = `/${"'".repeat(4095)}`
  const sums = '4294967295 10485760'
  const over = overwriteScript({ temp: '/tmp/infradesk-temp', target: long, backup: '/tmp/infradesk-side', expected: sums, next: sums }, MARKS, { uid: 1000 }).script
  const made = guardScript(long, MARKS, { uid: 0 }).script
  // 리눅스의 인자 하나는 128KB까지
  assert.ok(scriptLine(over).length < 128 * 1024 && scriptLine(made).length < 192 * 1024, `${scriptLine(over).length} ${scriptLine(made).length}`)
})

test('저장 글(맥): 연 것이 그 이름의 파일이 아니면 아무것도 비우지 않는다. 관리자 권한의 길은 그대로다', { skip: process.platform !== 'darwin' }, () => {
  const dir = realpathSync.native(tempDir())
  const at = (name: string): string => join(dir, name)
  for (const [name, text] of [['target', 'old'], ['temp', 'new'], ['kept', ''], ['victim', 'old']] as const) writeFileSync(at(name), text)
  const sum = (text: string): string => execFileSync('cksum', { input: text, encoding: 'utf8' }).trim()
  const paths = { temp: at('temp'), target: at('target'), backup: at('kept'), expected: sum('old'), next: sum('new') }
  const marks = { start: 'S', done: 'D' }
  const { script } = overwriteScript(paths, marks)
  // 4번으로 연 뒤에 이름을 링크로 바꾼다. 가리키는 곳의 내용은 원래 것과 같다
  const swapped = script.replace('f=$(', `rm "$to" && ln -s '${at('victim')}' "$to"; f=$(`)
  assert.notEqual(swapped, script)
  assert.equal(spawnSync('/bin/sh', ['-c', swapped]).status, SAVE_EXIT.target)
  assert.equal(readFileSync(at('victim'), 'utf8'), 'old')
  assert.doesNotMatch(overwriteScript(paths, marks, { uid: 501 }).script, /exec 5<>/)
})

// 저장의 글이 아직 도는지 묻는 글(savingScript)과 pid를 적는 일
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { overwriteScript, SAVE_EXIT, savingScript } from '../../src/main/commands/files/common/save'
import { cksum } from '../../src/main/ssh/files/cksum'
import { stillRunning } from '../../src/main/ssh/files/earlier'
import { tempDir } from '../helpers/temp'

const windows = process.platform === 'win32'
const MARKS = { start: 'mark-start', done: 'mark-done' }

function files() {
  const dir = realpathSync(tempDir())
  const [temp, backup, run] = ['a', 'b', 'c'].map((c) => join(dir, `infradesk-${c.repeat(24)}`)) as [string, string, string]
  const target = join(dir, 'file')
  for (const [path, content] of [[temp, 'new\n'], [backup, ''], [run, ''], [target, 'old\n']] as const) writeFileSync(path, content)
  return { dir, temp, backup, run, target }
}

const sh = (script: string) => spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
const done = (paths: { run: string; temp: string; backup: string }, script = savingScript(paths, MARKS).script): boolean => sh(script).stdout.includes('mark-done\n')

/** fd 3으로 holding을 연 채 사는 프로세스 */
async function process3(t: TestContext, holding?: string): Promise<number> {
  const fd = holding === undefined ? 'ignore' : openSync(holding, 'r')
  const child = spawn('/bin/sleep', ['20'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
  if (typeof fd === 'number') closeSync(fd)
  t.after(() => void child.kill('SIGKILL'))
  await new Promise((resolve) => child.once('spawn', resolve))
  return child.pid!
}

test('pid가 그 임시 파일을 3번으로 열고 있을 때만 도는 것이다. pid를 다시 쓴 남의 것은 아니다', { skip: windows }, async (t) => {
  const paths = files()
  const says = async (holding?: string): Promise<boolean> => {
    writeFileSync(paths.run, `${await process3(t, holding)}\n`)
    return done(paths)
  }
  assert.equal(await says(paths.temp), false)
  assert.equal(await says(), true)
  assert.equal(await says(paths.target), true)
  const other = join(paths.dir, `infradesk-${'d'.repeat(24)}`)
  writeFileSync(other, '')
  assert.equal(await says(other), true)
  // 죽은 pid, pid가 아닌 글
  for (const text of ['99999999\n', 'x; touch pwned\n']) {
    writeFileSync(paths.run, text)
    assert.equal(done(paths), true, text)
  }
})

test('리눅스의 길: /proc/<pid>/fd/3이 가리키는 것을 본다', { skip: windows }, async (t) => {
  const paths = files()
  const proc = join(paths.dir, 'proc')
  const pid = await process3(t)
  mkdirSync(join(proc, 'self', 'fd'), { recursive: true })
  writeFileSync(join(proc, 'self', 'fd', '0'), '')
  mkdirSync(join(proc, String(pid), 'fd'), { recursive: true })
  writeFileSync(paths.run, `${pid}\n`)
  const script = savingScript(paths, MARKS).script.replaceAll('/proc/', `${proc}/`)
  const link = join(proc, String(pid), 'fd', '3')
  // 읽지 못하면 그 글이 아니다(같은 사용자의 셸은 늘 읽힌다)
  assert.equal(done(paths, script), true)
  symlinkSync(`${paths.temp} (deleted)`, link)
  assert.equal(done(paths, script), false)
  // 3번은 있는데 가리키는 곳을 못 읽으면 아직 도는 것이다
  const unreadable = script.replace('$(readlink ', '$(false ')
  assert.notEqual(unreadable, script)
  assert.equal(done(paths, unreadable), false)
  // pid는 있는데 연 것을 볼 수 없으면 아직 도는 것이다
  rmSync(join(proc, String(pid)), { recursive: true })
  assert.equal(done(paths, script), false)
  writeFileSync(paths.run, '99999999\n')
  assert.equal(done(paths, script), true)
})

test('아직 pid를 적기 전이면 사본 자리를 없애고, 뒤늦게 시작한 글은 원래 파일에 손대지 않는다', { skip: windows }, () => {
  const paths = files()
  assert.equal(done(paths), true)
  assert.ok(!existsSync(paths.backup))
  const late = sh(overwriteScript({ temp: paths.temp, target: paths.target, backup: paths.backup, run: paths.run, expected: cksum(Buffer.from('old\n')), next: cksum(Buffer.from('new\n')) }, MARKS).script)
  assert.equal(late.status, SAVE_EXIT.noBackup)
  assert.equal(readFileSync(paths.target, 'utf8'), 'old\n')
  // 옮겨 둔 원래 내용이 있는 사본은 지우지 않는다
  writeFileSync(paths.backup, 'old\n')
  assert.equal(done(paths), true)
  assert.equal(readFileSync(paths.backup, 'utf8'), 'old\n')
})

test('pid를 적을 자리가 없으면 원래 파일에 손대지 않고 끝난다', { skip: windows }, () => {
  const paths = files()
  const script = overwriteScript({ temp: paths.temp, target: paths.target, backup: paths.backup, run: join(paths.dir, 'none'), expected: cksum(Buffer.from('old\n')), next: cksum(Buffer.from('new\n')) }, MARKS).script
  assert.equal(sh(script).status, SAVE_EXIT.noBackup)
  assert.equal(readFileSync(paths.target, 'utf8'), 'old\n')
  assert.ok(!existsSync(join(paths.dir, 'none')))
})

test('root의 글은 root로 물을 수 없으면 도는 것으로 본다. 답을 못 받아도 그렇다', async () => {
  const one = { temp: '/tmp/infradesk-a', backup: '/tmp/infradesk-b', run: '/tmp/infradesk-c' }
  let asked = 0
  const run = async () => (asked++, { ok: false as const, code: 'lost' as const })
  const signal = new AbortController().signal
  assert.equal(await stillRunning({ ...one, admin: true }, { run }, signal), true)
  assert.equal(asked, 0)
  assert.equal(await stillRunning({ ...one, admin: true }, { run, root: true }, signal), true)
  assert.equal(await stillRunning(one, { run }, signal), true)
  assert.equal(asked, 2)
})

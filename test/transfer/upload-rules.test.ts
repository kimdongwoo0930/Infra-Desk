// 업로드에서 서버 없이 보는 것: 화면이 보낸 값의 검사, 조각의 자리, 덮어쓰기 글(sh와 dash)
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { replaceScript, runningScript } from '../../src/main/commands/files/common/replace'
import { createTransferHandlers } from '../../src/main/ipc/transferHandlers'
import { createSlots } from '../../src/main/ssh/transfer/slots'
import { uploadPaths } from '../../src/preload/uploadPaths'
import { tempDir, unixModes } from '../helpers/temp'

test('preload는 File에서만 경로를 꺼낸다. 화면이 만든 File이나 글이 섞이면 아무것도 보내지 않는다', () => {
  const real = new File([], 'a')
  const made = new File([], 'b')
  const pathFor = (file: File): string => {
    if (!(file instanceof File)) throw new TypeError('not a File')
    return file === real ? '/home/u/a' : ''
  }
  assert.deepEqual(uploadPaths([real], pathFor), ['/home/u/a'])
  for (const files of [[made], [real, made], ['/etc/passwd'], [real, '/etc/passwd'], [{ path: '/etc/passwd' }], '/etc/passwd', undefined]) assert.deepEqual(uploadPaths(files, pathFor), [])
})

test('업로드 IPC: 절대 경로와 개수, 서버 폴더를 보고, 고르기 창은 요청이 맞을 때만 띄운다', async () => {
  const data = { servers: { get: () => ({}) } }
  const sent: unknown[] = []
  const asked: string[] = []
  let picked: string[] | null = null
  const told: string[] = []
  const during: number[] = []
  let choosing = 0
  const fake = { picking: () => (choosing++, () => void choosing--), lookUpload: (...args: unknown[]) => (sent.push(args), 'looked') }
  const h = createTransferHandlers(fake as never, data as never, async () => null, async (what) => (asked.push(what), during.push(choosing), picked), (serverId) => told.push(serverId))
  const refused = { ok: false, code: 'invalid-request', message: '요청이 올바르지 않아요' }
  const local = process.platform === 'win32' ? 'C:\\a' : '/a'
  const root = process.platform === 'win32' ? 'C:\\' : '/'
  for (const paths of [[], ['relative'], ['~/a'], [''], [root], [`${local}\0b`], Array(501).fill(local), local, undefined]) assert.deepEqual(h.lookUpload('abc', '/srv', paths), refused)
  for (const folder of ['relative', '', '/a/../b', 7]) {
    assert.deepEqual(h.lookUpload('abc', folder, [local]), refused)
    assert.deepEqual(await h.pickUpload('abc', folder, 'file'), refused)
  }
  assert.deepEqual(await h.pickUpload('abc', '/srv', '/etc/passwd'), refused)
  assert.deepEqual([sent, asked], [[], []])
  assert.equal(h.lookUpload('abc', '/', [local]), 'looked')
  assert.equal(await h.pickUpload('abc', '/srv', 'folder'), null)
  picked = [local]
  assert.equal(await h.pickUpload('abc', '/srv', 'file'), 'looked')
  // 고르는 창이 떠 있는 동안만 센다
  assert.deepEqual([during, choosing], [[1, 1], 0])
  // 고른 뒤에만 살펴본다고 알린다
  assert.deepEqual([asked, sent.length, told], [['folder', 'file'], 2, ['abc']])
})

test('조각의 자리: 정한 수를 넘지 않고, 다 쓰지 못할 자리가 있을 때만 다음 파일', async () => {
  const slots = createSlots(3)
  const small = slots.share(1)
  assert.equal(slots.room, true)
  const big = slots.share(10)
  assert.equal(slots.room, false)
  const held = [await small.take(), await big.take(), await big.take()]
  let fourth = false
  const next = big.take().then((release) => ((fourth = true), release))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fourth, false)
  held[0]!()
  held[0]!()
  const release = await next
  let fifth = false
  void big.take().then(() => (fifth = true))
  await new Promise((resolve) => setImmediate(resolve))
  // 두 번 돌려준 것은 한 번만 센다
  assert.equal(fifth, false)
  let woken = 0
  slots.watch(() => woken++)
  big.done()
  assert.deepEqual([slots.room, woken > 0], [true, true])
  release()
})

const shells = ['/bin/sh', '/bin/dash', '/usr/bin/dash'].filter((path) => existsSync(path))

test('덮어쓰기 글: 옮겨 담은 것, 비우기 전 실패, 비운 뒤 실패를 다른 값으로 (sh, dash)', { skip: process.platform === 'win32' }, () => {
  for (const shell of shells) {
    const dir = realpathSync.native(tempDir())
    const at = (name: string): string => join(dir, name)
    const file = (name: string, text: string): string => (writeFileSync(at(name), text), at(name))
    const ok = { temp: file("t'1", 'new one'), target: file('it\'s "a" $(x)\n', 'old') }
    const gone = { temp: file('t2', 'n'), target: at('none') }
    const link = { temp: file('t3', 'n'), target: at('link') }
    symlinkSync(file('victim', 'victim'), link.target)
    const locked = { temp: file('t4', 'n'), target: file('locked', 'old') }
    chmodSync(locked.target, 0o400)
    const noTemp = { temp: at('missing'), target: file('kept', 'old') }
    const broken = { temp: file('t6', 'BROKEN'), target: file('half', 'old') }
    // 쓰기만 된다: 비우기 전에 멈춘다
    const writeOnly = { temp: file('t7', 'n'), target: file('wo', 'old') }
    chmodSync(writeOnly.target, 0o200)
    mkdirSync(at('bin'))
    writeFileSync(at('bin/cat'), '#!/bin/sh\nd=$(/bin/cat)\ncase $d in BROKEN*) printf x; exit 1;; esac\nprintf \'%s\' "$d"\n', { mode: 0o755 })
    const mode = statSync(ok.target).mode
    const script = replaceScript([ok, gone, link, locked, noTemp, broken, writeOnly], { start: 'S', done: 'D' })
    const out = execFileSync(shell, ['-c', script.script], { env: { PATH: `${at('bin')}:/usr/bin:/bin` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    assert.deepEqual(out.split('\n'), ['S', 'D 0 0', 'D 1 11', 'D 2 11', `D 3 ${unixModes && process.getuid!() !== 0 ? 12 : 0}`, 'D 4 10', 'D 5 13', `D 6 ${unixModes && process.getuid!() !== 0 ? 12 : 0}`, ''], shell)
    assert.deepEqual([readFileSync(ok.target, 'utf8'), existsSync(ok.temp), statSync(ok.target).mode], ['new one', false, mode], shell)
    assert.deepEqual([readFileSync(at('victim'), 'utf8'), readFileSync(broken.temp, 'utf8'), readFileSync(broken.target, 'utf8')], ['victim', 'BROKEN', 'x'], shell)
  }
})

test('덮어쓰기 글: 임시 폴더가 바꿔치기됐으면 비우기 전에 멈춘다 (sh, dash)', { skip: !unixModes }, () => {
  for (const shell of shells) {
    const top = realpathSync.native(tempDir())
    const at = (...names: string[]): string => join(top, ...names)
    const folder = (name: string, mode: number): string => {
      mkdirSync(at(name))
      chmodSync(at(name), mode)
      return at(name)
    }
    writeFileSync(at('secret'), 'SECRET', { mode: 0o600 })
    writeFileSync(at('target'), 'old')
    const run = (...temps: string[]): string[] => {
      const script = replaceScript(temps.map((temp) => ({ temp, target: at('target') })), { start: 'S', done: 'D' })
      return execFileSync(shell, ['-c', script.script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').slice(1, -1)
    }

    // 내 것이지만 남이 쓸 수 있는 폴더를 우리 이름으로 옮겨 놓았다. 남이 그 안에 넣은 것은 읽지 않는다
    for (const [n, mode] of [0o775, 0o757, 0o777].entries()) {
      const theirs = folder(`group${n}`, mode)
      symlinkSync(at('secret'), join(theirs, 'x'))
      writeFileSync(join(theirs, 'y'), 'planted')
      renameSync(theirs, at(`moved${n}`))
      assert.deepEqual(run(at(`moved${n}`, 'x'), at(`moved${n}`, 'y')).map((line) => line.split(' ')[2]), ['15', '15'], shell)
    }
    // 폴더를 링크로 바꿨다: 남이 쓸 수 있는 곳, 그 이름이 없는 내 폴더, 파일, 없는 곳
    const open = folder('open', 0o777)
    writeFileSync(join(open, 'x'), 'planted')
    symlinkSync(open, at('to-open'))
    symlinkSync(folder('private', 0o700), at('to-private'))
    symlinkSync(at('secret'), at('to-file'))
    for (const [name, exit] of [['to-open', 15], ['to-private', 10], ['to-file', 15], ['none', 15]] as const) assert.deepEqual(run(at(name, 'x')), [`D 0 ${exit}`], `${shell} ${name}`)
    assert.equal(readFileSync(at('target'), 'utf8'), 'old', shell)

    // 폴더가 여럿이면 못 들어간 것만 실패한다
    writeFileSync(join(folder('ours', 0o700), 'x'), 'new')
    assert.deepEqual(run(at('none', 'x'), at('ours', 'x')), ['D 0 15', 'D 1 0'], shell)
    assert.equal(readFileSync(at('target'), 'utf8'), 'new', shell)
    for (const name of ['target', 'secret']) rmSync(at(name))
  }
})

test('덮어쓰기 확인 글: pid가 살아 있고 지금 폴더가 우리 임시 폴더일 때만 아직 도는 것이다. 경로에 한글이 있어도. 끄지 않는다', { skip: process.platform === 'win32' }, async () => {
  // 서버의 명령은 LC_ALL=C로 돈다. 맥의 lsof는 그때 한글을 \xed처럼 찍는다
  const base = join(realpathSync.native(tempDir()), '한글 폴더')
  const dir = join(base, `.infradesk-${'a'.repeat(24)}`)
  const other = join(base, `.infradesk-${'b'.repeat(24)}`)
  for (const path of [dir, other]) mkdirSync(path, { recursive: true })
  const elsewhere = realpathSync.native(tempDir())
  const ended = (folder = dir): boolean => execFileSync('/bin/sh', ['-c', runningScript(folder, { done: 'D' }).script], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, LC_ALL: 'C' } }) === 'D\n'
  assert.deepEqual([ended(), ended(join(dir, 'none'))], [true, true])
  const sleeper = (cwd: string) => spawn('/bin/sleep', ['20'], { cwd, stdio: 'ignore' })
  const inside = sleeper(dir)
  const outside = sleeper(elsewhere)
  try {
    await Promise.all([inside, outside].map((child) => once(child, 'spawn')))
    writeFileSync(join(dir, 'run'), `${inside.pid}\n`)
    assert.equal(ended(), false)
    assert.equal(inside.exitCode, null)
    // 한 글이 폴더 여럿을 돈다. 지금 다른 임시 폴더에 있어도 도는 것이다
    writeFileSync(join(other, 'run'), `${inside.pid}\n`)
    assert.equal(ended(other), false)
    // 같은 pid를 다른 프로세스가 쓰게 됐다
    writeFileSync(join(dir, 'run'), `${outside.pid}\n`)
    assert.equal(ended(), true)
    inside.kill()
    await once(inside, 'exit')
    writeFileSync(join(dir, 'run'), `${inside.pid}\n`)
    assert.equal(ended(), true)
    writeFileSync(join(dir, 'run'), '-1; echo D\n')
    assert.equal(ended(), true)
    // 남이 놓은 FIFO를 열고 멈추지 않는다
    rmSync(join(dir, 'run'))
    execFileSync('mkfifo', [join(dir, 'run')])
    assert.equal(ended(), true)
  } finally {
    inside.kill()
    outside.kill()
  }
})

/** 검사를 지난 뒤, 열기 앞에 이름을 바꿔치기하는 것을 흉내 낸다: stat을 처음 부를 때 링크를 놓는다 */
test('덮어쓰기 글(맥): 연 것이 그 이름의 파일이 아니면 아무것도 비우지 않는다', { skip: process.platform !== 'darwin' }, () => {
  const dir = realpathSync.native(tempDir())
  const at = (...names: string[]): string => join(dir, ...names)
  mkdirSync(at('tmp'), { mode: 0o700 })
  writeFileSync(at('tmp', 't'), 'new')
  writeFileSync(at('target'), 'old')
  writeFileSync(at('victim'), 'victim')
  const { script } = replaceScript([{ temp: at('tmp', 't'), target: at('target') }], { start: 'S', done: 'D' })
  // 연 뒤에 이름을 링크로 바꾼다
  const swapped = script.replace('opened "$1" "$2"; return', `rm "$2" && ln -s '${at('victim')}' "$2"; opened "$1" "$2"; return`)
  assert.notEqual(swapped, script)
  assert.equal(execFileSync('/bin/sh', ['-c', swapped], { encoding: 'utf8' }), 'S\nD 0 11\n')
  assert.deepEqual([readFileSync(at('victim'), 'utf8'), readFileSync(at('tmp', 't'), 'utf8')], ['victim', 'new'])
})

test('이어 하기 IPC: 줄 번호와 답의 모양, 저장한 서버만', () => {
  const data = { servers: { get: (id: string) => (id === 'abc' ? {} : undefined) } }
  const called: unknown[][] = []
  const h = createTransferHandlers({ resume: (...args: unknown[]) => void called.push(args), resumeAll: (...args: unknown[]) => void called.push(args) } as never, data as never, async () => null, async () => null)
  // 답에는 보고 답한 물음의 수가 있어야 한다
  for (const [id, answer, count] of [['1', undefined], [-1, undefined], [1.5, undefined], [1, 'both', 1], [1, {}, 1], [1, true, 1], [1, 'target'], [1, 'target', '1'], [1, 'source', -1]]) h.resume(id, answer, count)
  h.resumeAll('nope')
  h.resumeAll(7)
  assert.deepEqual(called, [])
  h.resume(1, undefined, undefined)
  h.resume(2, null, undefined)
  h.resume(3, 'target', 2)
  h.resumeAll('abc')
  assert.deepEqual(called, [[1], [2], [3, 'target', 2], ['abc']])
})

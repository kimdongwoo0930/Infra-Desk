// 업로드에서 서버 없이 보는 것: 화면이 보낸 값의 검사, 조각의 자리, 덮어쓰기 글(sh와 dash)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { replaceScript } from '../../src/main/commands/files/common/replace'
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
  const h = createTransferHandlers({ lookUpload: (...args: unknown[]) => (sent.push(args), 'looked') } as never, data as never, async () => null, async (what) => (asked.push(what), picked), (serverId) => told.push(serverId))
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

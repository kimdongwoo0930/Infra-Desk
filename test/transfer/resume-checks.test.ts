// 이어 붙이기 전의 확인과, 답만 잃어버린 것, 폴더, 셸 없는 서버. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { boxed } from './setup'

const skip = process.platform === 'win32'
const MB = 1024 * 1024
const SIZE = 12 * MB
const options = { resumeMin: MB, resumeTail: 64 * 1024, idleMs: () => 60_000 }
const slow = { rate: 12 * MB, downRate: 12 * MB }
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
const HALF = SIZE / 2

type Boxed = Awaited<ReturnType<typeof boxed>>
const line = (s: Boxed) => s.transfers.list()[0]!
const all = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).sort()

async function cutAt(s: Boxed, bytes: number): Promise<void> {
  await until(() => line(s).bytesDone >= bytes, '어느 만큼 옮김', 20_000)
  s.proxy!.cut()
  await until(() => line(s).state === 'paused', '멈춤')
}

/** 눌러서 이어 하고, 그동안 양쪽으로 건넌 양 */
async function again(s: Boxed, answer?: 'source' | 'target') {
  const before = { ...s.proxy!.moved }
  s.transfers.resume(line(s).id, answer)
  await until(() => !['waiting', 'running', 'paused'].includes(line(s).state), `이어 한 것이 끝남(${line(s).state})`, 20_000)
  return { up: s.proxy!.moved.up - before.up, down: s.proxy!.moved.down - before.down }
}

/** 받다가 반에서 끊는다. part는 이 PC의 임시 파일 */
async function halfDownload(t: TestContext, extra: Parameters<typeof boxed>[2] = {}) {
  const s = await boxed(t, options, { slow, ...extra })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  utimesSync(s.at('big'), 1_700_000_000, 1_700_000_000)
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await cutAt(s, HALF)
  const part = (): string => join(s.into, s.files().find((name) => name.endsWith('.part'))!)
  return { s, part }
}

/** 올리다가 반에서 끊는다 */
async function halfUpload(t: TestContext, overwrite = false, extra: Parameters<typeof boxed>[2] = {}) {
  const s = await boxed(t, options, { slow, ...extra })
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(SIZE))
  utimesSync(local, 1_700_000_000, 1_700_000_000)
  const dest = join(s.server.box, 'dest')
  mkdirSync(dest)
  if (overwrite) writeFileSync(join(dest, 'big'), 'old')
  const look = ok(await s.transfers.lookUpload(s.id, dest, [local]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  await cutAt(s, HALF)
  const temp = (): string => join(dest, all(dest).find((name) => /infradesk-[0-9a-f]{24}$/.test(name) && statSync(join(dest, name)).isFile())!)
  return { s, local, dest, temp }
}

function spoil(path: string, at: number): void {
  const file = openSync(path, 'r+')
  writeSync(file, Buffer.alloc(4096), 0, 4096, at)
  closeSync(file)
}

test('받던 임시 파일의 앞부분이 망가졌으면 처음부터 받는다', { skip }, async (t) => {
  const { s, part } = await halfDownload(t)
  spoil(part(), MB)
  const moved = await again(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.ok(moved.down > SIZE, `처음부터 ${moved.down}`)
})

test('올리던 임시 파일의 앞부분이 망가졌으면 처음부터 올린다', { skip }, async (t) => {
  const { s, local, dest, temp } = await halfUpload(t)
  spoil(temp(), MB)
  const moved = await again(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(join(dest, 'big')), sha(local))
  assert.deepEqual(all(dest), ['big'])
  assert.ok(moved.up > SIZE, `처음부터 ${moved.up}`)
})

test('받던 임시 파일이 링크로 바뀌었으면 링크 너머를 건드리지 않고 처음부터 받는다', { skip }, async (t) => {
  const { s, part } = await halfDownload(t)
  const victim = join(tempDir(), 'victim')
  writeFileSync(victim, readFileSync(part()))
  const before = sha(victim)
  const path = part()
  rmSync(path)
  symlinkSync(victim, path)
  await again(s)
  assert.equal(line(s).state, 'done')
  assert.equal(sha(victim), before)
  assert.equal(sha(s.local('big')), sha(s.at('big')))
})

test('올리던 임시 파일이 링크로 바뀌었으면 링크 너머를 건드리지 않고 처음부터 올린다', { skip }, async (t) => {
  const { s, local, dest, temp } = await halfUpload(t)
  const victim = join(dest, 'victim')
  const path = temp()
  copyFileSync(path, victim)
  const before = sha(victim)
  rmSync(path)
  symlinkSync(victim, path)
  await again(s)
  assert.equal(line(s).state, 'done')
  assert.equal(sha(victim), before)
  assert.equal(sha(join(dest, 'big')), sha(local))
})

test('받던 원본이 같은 크기로 바뀌었으면 묻고, 답하면 새 것을 처음부터 받는다', { skip }, async (t) => {
  const { s } = await halfDownload(t)
  writeFileSync(s.at('big'), randomBytes(SIZE))
  await again(s)
  assert.deepEqual([line(s).state, line(s).ask], ['asking', { kind: 'source', count: 1 }])
  await again(s, 'source')
  assert.equal(line(s).state, 'done')
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.deepEqual(s.files(), ['big'])
})

test('올리던 원본이 같은 크기로 바뀌었으면 묻는다. 답한 뒤에 또 바뀌면 다시 묻는다', { skip }, async (t) => {
  const { s, local, dest } = await halfUpload(t)
  writeFileSync(local, randomBytes(SIZE))
  await again(s)
  assert.deepEqual([line(s).state, line(s).ask?.kind], ['asking', 'source'])
  writeFileSync(local, randomBytes(SIZE - 1))
  await again(s, 'source')
  assert.deepEqual([line(s).state, line(s).ask?.kind], ['asking', 'source'])
  await again(s, 'source')
  assert.equal(line(s).state, 'done')
  assert.equal(sha(join(dest, 'big')), sha(local))
})

test('뒤에 쌓이기만 한 로그는 묻지 않고 이어 한 때의 파일 전체를 받는다', { skip }, async (t) => {
  const { s } = await halfDownload(t)
  appendFileSync(s.at('big'), 'more\n')
  const moved = await again(s)
  assert.deepEqual([line(s).state, line(s).bytes, line(s).bytesDone, sha(s.local('big'))], ['done', SIZE + 5, SIZE + 5, sha(s.at('big'))])
  assert.ok(moved.down < HALF + 3 * MB, `${moved.down}`)
})

test('올리던 로그가 뒤에 쌓여도 묻지 않고 이어 한 때의 파일 전체를 올린다', { skip }, async (t) => {
  const { s, local, dest } = await halfUpload(t)
  appendFileSync(local, 'more\n')
  const moved = await again(s)
  assert.deepEqual([line(s).state, line(s).bytes, line(s).bytesDone, sha(join(dest, 'big'))], ['done', SIZE + 5, SIZE + 5, sha(local)])
  assert.ok(moved.up < HALF + 3 * MB, `${moved.up}`)
})

/** 앞 9MiB는 두고 그 뒤를 바꾸며 1MiB 키운다(zip을 다시 묶은 것처럼) */
function regrow(path: string): void {
  const file = openSync(path, 'r+')
  writeSync(file, randomBytes(SIZE - 9 * MB + MB), 0, SIZE - 9 * MB + MB, 9 * MB)
  closeSync(file)
}

test('앞은 그대로이고 뒤가 바뀌며 커진 원본은 지금 것 전체를 받고 올린다', { skip }, async (t) => {
  const down = await halfDownload(t)
  regrow(down.s.at('big'))
  const got = await again(down.s)
  assert.deepEqual([line(down.s).state, sha(down.s.local('big'))], ['done', sha(down.s.at('big'))])
  assert.ok(got.down < SIZE, `${got.down}`)

  const up = await halfUpload(t)
  regrow(up.local)
  const sent = await again(up.s)
  assert.deepEqual([line(up.s).state, sha(join(up.dest, 'big'))], ['done', sha(up.local)])
  assert.ok(sent.up < SIZE, `${sent.up}`)
})

test('올리던 사이에 덮을 파일이 바뀌었으면 묻고, 답하면 올려 둔 것으로 덮는다', { skip }, async (t) => {
  const { s, local, dest } = await halfUpload(t, true)
  writeFileSync(join(dest, 'big'), 'changed on the server')
  await again(s)
  assert.deepEqual([line(s).state, line(s).ask], ['asking', { kind: 'target', count: 1 }])
  assert.equal(readFileSync(join(dest, 'big'), 'utf8'), 'changed on the server')
  await again(s, 'target')
  assert.equal(line(s).state, 'done')
  assert.equal(sha(join(dest, 'big')), sha(local))
  assert.deepEqual(all(dest), ['big'])
})

test('이름을 주고 답만 잃었으면 다시 옮기지 않고 끝난 것으로 본다', { skip }, async (t) => {
  const up = await halfUpload(t)
  // 서버는 이름까지 준 것처럼
  rmSync(up.temp())
  copyFileSync(up.local, join(up.dest, 'big'))
  utimesSync(join(up.dest, 'big'), 1_700_000_000, 1_700_000_000)
  const sent = await again(up.s)
  assert.deepEqual([line(up.s).state, line(up.s).message, all(up.dest)], ['done', undefined, ['big']])
  assert.ok(sent.up < MB, `${sent.up}`)

  const down = await halfDownload(t)
  rmSync(down.part())
  copyFileSync(down.s.at('big'), down.s.local('big'))
  utimesSync(down.s.local('big'), 1_700_000_000, 1_700_000_000)
  const got = await again(down.s)
  assert.deepEqual([line(down.s).state, down.s.files()], ['done', ['big']])
  assert.ok(got.down < MB, `${got.down}`)
})

/** slow가 있는 동안의 cat은 앞을 쓰고 쉰 뒤 code로 끝나거나 마저 쓴다 */
async function cutOverwrite(t: TestContext, seconds: number, then: string) {
  const s = await boxed(t, options, { bin: true, slow: {} })
  const flag = join(s.server.box, 'flag')
  mkdirSync(join(s.server.box, 'bin'), { recursive: true })
  writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${flag}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; /bin/rm "${flag}"; /bin/sleep ${seconds}; ${then} fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  const local = join(tempDir(), 'conf')
  writeFileSync(local, 'A'.repeat(5000))
  writeFileSync(s.at('conf'), 'old')
  writeFileSync(flag, '')
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
  ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  await until(() => line(s).finishing === true && statSync(s.at('conf')).size === 1000, '덮어쓰는 중')
  s.proxy!.cut()
  await until(() => line(s).state === 'paused', '멈춤')
  return { s, local }
}

test('덮어쓰기의 답만 잃었으면, 글이 끝나기를 기다려 내용이 같을 때 끝난 것으로 본다', { skip }, async (t) => {
  const { s, local } = await cutOverwrite(t, 2, '')
  const moved = await again(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(readFileSync(s.at('conf'), 'utf8'), readFileSync(local, 'utf8'))
  assert.deepEqual(readdirSync(s.at()), ['conf'])
  assert.ok(moved.up < 100_000, `${moved.up}`)
})

test('비운 뒤에 끝난 덮어쓰기는, 우리가 쓰다 만 그대로면 묻지 않고 올려 둔 것으로 다시 덮는다', { skip }, async (t) => {
  const { s, local } = await cutOverwrite(t, 1, 'exit 1;')
  await until(() => !(readdirSync(s.at(), { recursive: true }) as string[]).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  assert.equal(statSync(s.at('conf')).size, 1000)
  await again(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(readFileSync(s.at('conf'), 'utf8'), readFileSync(local, 'utf8'))
  assert.deepEqual(readdirSync(s.at()), ['conf'])
})

/** 작은 것 300개와 큰 것 하나 */
function tree(root: string): void {
  mkdirSync(join(root, 'sub', 'deep'), { recursive: true })
  for (let n = 0; n < 300; n++) writeFileSync(join(root, n % 2 ? 'sub' : 'sub/deep', `s${n}`), randomBytes(2000))
  writeFileSync(join(root, 'zbig'), randomBytes(SIZE))
}
const contents = (root: string): string[] => all(root).map((name) => (statSync(join(root, name)).isDirectory() ? `${name}/` : `${name} ${sha(join(root, name))}`))

for (const direction of ['download', 'upload'] as const) {
  test(`폴더(작은 것 300개와 큰 것)를 ${direction === 'upload' ? '올리다' : '받다'} 끊겨도 이어서 같은 내용이 된다`, { skip, timeout: 60_000 }, async (t) => {
    const s = await boxed(t, options, { slow })
    const from = direction === 'upload' ? join(tempDir(), 'top') : s.at('top')
    mkdirSync(from, { recursive: true })
    tree(from)
    const dest = join(s.server.box, 'dest')
    mkdirSync(dest)
    const look = ok(await (direction === 'upload' ? s.transfers.lookUpload(s.id, dest, [from]) : s.transfers.look(s.id, [from])))
    ok(await s.transfers.start(s.id, look.ticket, []))
    await cutAt(s, HALF)
    const moved = await again(s)
    assert.deepEqual([line(s).state, line(s).message, line(s).filesDone, line(s).bytesDone], ['done', undefined, 301, SIZE + 600_000])
    assert.deepEqual(contents(direction === 'upload' ? join(dest, 'top') : s.local('top')), contents(from))
    assert.ok(moved[direction === 'upload' ? 'up' : 'down'] < HALF + 4 * MB, JSON.stringify(moved))
  })
}

test('셸이 없는(SFTP만 되는) 서버는 앞부분을 잴 수 없어 처음부터 한다', { skip: process.platform !== 'darwin' }, async (t) => {
  const up = await halfUpload(t, false, { restricted: true })
  const sent = await again(up.s)
  assert.deepEqual([line(up.s).state, line(up.s).message], ['done', undefined])
  assert.equal(sha(join(up.dest, 'big')), sha(up.local))
  assert.deepEqual(all(up.dest), ['big'])
  assert.ok(sent.up > SIZE, `${sent.up}`)

  const down = await halfDownload(t, { restricted: true })
  await again(down.s)
  assert.equal(line(down.s).state, 'done')
  assert.equal(sha(down.s.local('big')), sha(down.s.at('big')))
  assert.ok(!existsSync(join(down.s.into, 'big (2)')))
})

test('앞의 덮어쓰기가 아직 돌면 실패로 하지 않고 멈춰 두었다가, 끝난 뒤에 잇는다', { skip }, async (t) => {
  const s = await boxed(t, { ...options, replaceWait: { pollMs: 100, maxMs: 500 } }, { bin: true, slow: {} })
  const flag = join(s.server.box, 'flag')
  mkdirSync(join(s.server.box, 'bin'), { recursive: true })
  writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${flag}" ]; then /bin/dd bs=1000 count=1 2>/dev/null; /bin/rm "${flag}"; /bin/sleep 3; fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  const local = join(tempDir(), 'conf')
  writeFileSync(local, 'A'.repeat(5000))
  writeFileSync(s.at('conf'), 'old')
  writeFileSync(flag, '')
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
  ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  await until(() => line(s).finishing === true && statSync(s.at('conf')).size === 1000, '덮어쓰는 중')
  s.proxy!.cut()
  await until(() => line(s).state === 'paused', '멈춤')
  s.transfers.resume(line(s).id)
  await until(() => line(s).message !== undefined, '기다려 달라는 말')
  assert.deepEqual([line(s).state, line(s).auto, line(s).message], ['paused', true, '앞의 덮어쓰기가 서버에서 끝나기를 기다려요'])
  await until(() => !readdirSync(s.at(), { recursive: true }).some((name) => String(name).endsWith('run')), '앞의 글이 끝남', 10_000)
  await again(s)
  assert.deepEqual([line(s).state, readFileSync(s.at('conf'), 'utf8')], ['done', 'A'.repeat(5000)])
})

test('덮어쓰던 것을 기억한 채로 껐다 켜도 결과를 확인해 끝낸다', { skip }, async (t) => {
  const { s } = await cutOverwrite(t, 1, '')
  const save = { dataDir: s.dir, saveMs: 50, ...options }
  // 저장하는 앱이 아니었으므로, 저장하는 앱으로 처음부터 한 번 더
  s.transfers.cancel(line(s).id)
  await until(() => !(readdirSync(s.at(), { recursive: true }) as string[]).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  const app = s.reopen(save)
  t.after(() => app.closeAll())
  const flag = join(s.server.box, 'flag')
  writeFileSync(s.at('conf'), 'old')
  writeFileSync(flag, '')
  const local = join(tempDir(), 'conf')
  writeFileSync(local, 'B'.repeat(5000))
  const look = ok(await app.lookUpload(s.id, s.at(), [local]))
  ok(await app.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  await until(() => app.list()[0]!.finishing === true && statSync(s.at('conf')).size === 1000, '덮어쓰는 중')
  app.closeAll()
  await app.idle()
  assert.match(readFileSync(join(s.dir, 'transfers', 'state.json'), 'utf8'), /"replacing":true/)
  const next = s.reopen(save)
  t.after(() => next.closeAll())
  await next.loaded
  next.resume(next.list()[0]!.id)
  await until(() => next.list()[0]!.state === 'done', '끝남', 20_000)
  assert.equal(readFileSync(s.at('conf'), 'utf8'), 'B'.repeat(5000))
})

test('비우다 만 파일을 그사이 사용자가 고쳤으면 다시 덮기 전에 묻고, 답하면 덮는다', { skip }, async (t) => {
  const { s, local } = await cutOverwrite(t, 1, 'exit 1;')
  await until(() => !(readdirSync(s.at(), { recursive: true }) as string[]).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  writeFileSync(s.at('conf'), 'restored by hand')
  await again(s)
  assert.deepEqual([line(s).state, line(s).ask, readFileSync(s.at('conf'), 'utf8')], ['asking', { kind: 'target', count: 1, began: true }, 'restored by hand'])
  await again(s, 'target')
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(readFileSync(s.at('conf'), 'utf8'), readFileSync(local, 'utf8'))
  assert.deepEqual(readdirSync(s.at()), ['conf'])
})

test('비우다 만 파일이 0바이트면 묻지 않고 다시 덮는다. 고쳐 놓은 것을 두고 취소하면 올려 둔 것을 치운다', { skip }, async (t) => {
  const empty = await cutOverwrite(t, 1, 'exit 1;')
  await until(() => !(readdirSync(empty.s.at(), { recursive: true }) as string[]).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  writeFileSync(empty.s.at('conf'), '')
  await again(empty.s)
  assert.deepEqual([line(empty.s).state, readFileSync(empty.s.at('conf'), 'utf8')], ['done', readFileSync(empty.local, 'utf8')])

  const { s } = await cutOverwrite(t, 1, 'exit 1;')
  await until(() => !(readdirSync(s.at(), { recursive: true }) as string[]).some((name) => name.endsWith('run')), '앞의 글이 끝남', 10_000)
  writeFileSync(s.at('conf'), 'mine')
  await again(s)
  s.transfers.cancel(line(s).id)
  await until(() => readdirSync(s.at()).length === 1, '치움')
  assert.equal(readFileSync(s.at('conf'), 'utf8'), 'mine')
})

test('덮어쓰기 명령을 보낼 때는, 덮는 중이라는 것이 이미 디스크에 적혀 있다', { skip }, async (t) => {
  const s = await boxed(t, options, { bin: true, slow: {} })
  // 모아 적는 간격을 길게: 기다려서 적은 것만 보인다
  const app = s.reopen({ dataDir: s.dir, saveMs: 60_000, ...options })
  t.after(() => app.closeAll())
  await app.loaded
  mkdirSync(join(s.server.box, 'bin'), { recursive: true })
  const go = join(s.server.box, 'go')
  writeFileSync(join(s.server.box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\n/bin/dd bs=1000 count=1 2>/dev/null\nwhile [ ! -e "${go}" ]; do /bin/sleep 0.05; done\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  const local = join(tempDir(), 'conf')
  writeFileSync(local, 'A'.repeat(5000))
  writeFileSync(s.at('conf'), 'O'.repeat(5000))
  const look = ok(await app.lookUpload(s.id, s.at(), [local]))
  ok(await app.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'overwrite' }]))
  await until(() => statSync(s.at('conf')).size === 1000, '덮어쓰는 중')
  const state = JSON.parse(readFileSync(join(s.dir, 'transfers', 'state.json'), 'utf8'))
  assert.deepEqual([JSON.stringify(state.lines).includes('"replacing":true'), state.unsure.length], [true, 1])
  writeFileSync(go, '')
  await until(() => app.list()[0]!.state === 'done', '덮음')
})

test('덮다 멈춘 줄을 취소하면 온전한 새 파일이 어디 있는지 알린다', { skip }, async (t) => {
  const { s } = await cutOverwrite(t, 1, 'exit 1;')
  s.transfers.cancel(line(s).id)
  assert.equal(line(s).state, 'stopped')
  assert.match(line(s).message!, /새 파일이 남아 있으면 서버의 .*infradesk-[0-9a-f]{24}에 있어요/)
})

test('멈춘 사이 올리던 폴더가 링크로 바뀌었으면 그 너머에 올리지 않고 멈춘다', { skip }, async (t) => {
  for (const overwrite of [false, true]) {
    const { s, dest } = await halfUpload(t, overwrite)
    const other = join(s.server.box, 'private')
    mkdirSync(other)
    renameSync(dest, `${dest}-old`)
    symlinkSync(other, dest)
    s.transfers.resume(line(s).id)
    await until(() => line(s).message !== undefined && line(s).state === 'paused', '멈춤')
    assert.equal(line(s).message, '올릴 폴더가 없어졌거나 바뀌었어요')
    assert.deepEqual(readdirSync(other), [])
  }
})

test('덮어쓸 파일이 없어져 새 파일이 된 것은 0600으로 남기지 않는다', { skip }, async (t) => {
  const { s, local, dest } = await halfUpload(t, true)
  rmSync(join(dest, 'big'))
  await again(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(join(dest, 'big')), sha(local))
  assert.equal(statSync(join(dest, 'big')).mode & 0o777, (statSync(local).mode & 0o755) | 0o600)
})

/** 끊긴 사이 그 이름에 크기와 때만 같은 남의 파일이 놓이고, 우리 임시 파일은 없어진다 */
function impostor(path: string): void {
  writeFileSync(path, randomBytes(SIZE))
  utimesSync(path, 1_700_000_000, 1_700_000_000)
}

test('크기와 때만 같은 남의 파일은 우리가 옮긴 것으로 보지 않는다', { skip }, async (t) => {
  const up = await halfUpload(t)
  impostor(join(up.dest, 'big'))
  rmSync(up.temp())
  await again(up.s)
  // 그사이 생긴 이름이라 덮지 않고 말한다
  assert.notEqual(line(up.s).state, 'done')
  assert.notEqual(sha(join(up.dest, 'big')), sha(up.local))

  const down = await halfDownload(t)
  impostor(down.s.local('big'))
  rmSync(down.part())
  const other = sha(down.s.local('big'))
  await again(down.s)
  // 남의 것은 그대로 두고, 그사이 생긴 이름이라고 말한다
  assert.notEqual(line(down.s).state, 'done')
  assert.equal(sha(down.s.local('big')), other)
})

test('셸이 없는 서버의 올리기는 답만 잃은 것을 올릴 때 적어 둔 주인으로 본다', { skip: process.platform !== 'darwin' }, async (t) => {
  const up = await halfUpload(t, false, { restricted: true })
  rmSync(up.temp())
  copyFileSync(up.local, join(up.dest, 'big'))
  utimesSync(join(up.dest, 'big'), 1_700_000_000, 1_700_000_000)
  const sent = await again(up.s)
  assert.deepEqual([line(up.s).state, all(up.dest)], ['done', ['big']])
  assert.ok(sent.up < MB, `${sent.up}`)
})

test('폴더의 물음에는 어느 파일인지 같이 오고, 본 것과 수가 다른 답은 받지 않고 다시 보인다', { skip }, async (t) => {
  const s = await boxed(t, { ...options, filesPerServer: 2 }, { slow })
  mkdirSync(s.at('dir'))
  for (const name of ['a', 'b']) writeFileSync(s.at('dir', name), randomBytes(SIZE / 2))
  const look = ok(await s.transfers.look(s.id, [s.at('dir')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await cutAt(s, MB * 2)
  for (const name of ['a', 'b']) writeFileSync(s.at('dir', name), randomBytes(SIZE / 2 + 1))
  await again(s)
  assert.deepEqual([line(s).state, line(s).ask?.count, line(s).ask?.places?.sort()], ['asking', 2, ['a', 'b']])
  s.transfers.resume(line(s).id, 'source', 1)
  s.transfers.resume(line(s).id, 'target', 2)
  assert.deepEqual([line(s).state, line(s).ask?.count], ['asking', 2])
  s.transfers.resume(line(s).id, 'source', 2)
  await until(() => line(s).state === 'done', '다 받음', 20_000)
})

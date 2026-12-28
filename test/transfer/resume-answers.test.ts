// 답만 잃어버린 것, 폴더, 셸 없는 서버, 끝나지 않은 덮어쓰기. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { boxed } from './setup'
import { skip, MB, SIZE, options, slow, sha, HALF, line, all, cutAt, again, halfDownload, halfUpload, cutOverwrite } from './resume-setup'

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

// 덮다 만 파일, 남의 파일, 폴더의 물음. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { boxed } from './setup'
import { skip, MB, SIZE, options, slow, sha, line, all, cutAt, again, halfDownload, halfUpload, cutOverwrite } from './resume-setup'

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
  // 천천히 받고 파일을 크게: 한 파일이 늦게 시작해도 둘 다 도는 중인 때가 있다
  const s = await boxed(t, { ...options, filesPerServer: 2 }, { slow: { downRate: 6 * MB } })
  mkdirSync(s.at('dir'))
  for (const name of ['a', 'b']) writeFileSync(s.at('dir', name), randomBytes(SIZE))
  const look = ok(await s.transfers.look(s.id, [s.at('dir')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  // 두 파일 모두 이어 붙일 만큼(resumeMin) 넘게 받은 뒤에 끊는다. 모자란 파일은 묻지 않고 처음부터 한다
  const all = (): string[] => (readdirSync(s.into, { recursive: true }) as string[]).filter((name) => name.endsWith('.part'))
  await until(() => all().length === 2 && all().every((name) => statSync(join(s.into, name)).size > MB * 3), '둘 다 받는 중', 30_000)
  await cutAt(s, MB * 6)
  for (const name of ['a', 'b']) writeFileSync(s.at('dir', name), randomBytes(SIZE + 1))
  await again(s)
  assert.deepEqual([line(s).state, line(s).ask?.count, line(s).ask?.places?.sort()], ['asking', 2, ['a', 'b']])
  s.transfers.resume(line(s).id, 'source', 1)
  s.transfers.resume(line(s).id, 'target', 2)
  assert.deepEqual([line(s).state, line(s).ask?.count], ['asking', 2])
  s.transfers.resume(line(s).id, 'source', 2)
  await until(() => line(s).state === 'done', '다 받음', 20_000)
})

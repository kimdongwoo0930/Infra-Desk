// 이어 붙이기 전의 확인: 망가지거나 바뀐 임시 파일과 원본. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, copyFileSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tempDir } from '../helpers/temp'
import { skip, MB, SIZE, sha, HALF, line, all, again, halfDownload, halfUpload } from './resume-setup'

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

// 끊긴 전송을 이어서 한다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { makeKey } from '../helpers/ssh-practice'
import { tempDir } from '../helpers/temp'
import { resumed } from './resume-setup'
import { boxed } from './setup'
import { stops } from './stuck'

const skip = process.platform === 'win32'
const MB = 1024 * 1024
const SIZE = 24 * MB
const options = { resumeMin: MB, resumeTail: 64 * 1024, idleMs: () => 60_000 }
const slow = { rate: 20 * MB, downRate: 20 * MB }
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

type Boxed = Awaited<ReturnType<typeof boxed>>
const line = (s: Boxed) => s.transfers.list()[0]!

async function cutAt(s: Boxed, bytes: number): Promise<void> {
  await until(() => line(s).bytesDone >= bytes, '어느 만큼 옮김')
  s.proxy!.cut()
  await stops(() => line(s).state === 'paused', '멈춤')
}

async function upload(t: TestContext, extra: Parameters<typeof boxed>[1] = {}) {
  const s = await boxed(t, { ...options, ...extra }, { slow })
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(SIZE))
  const dest = join(s.server.box, 'dest')
  mkdirSync(dest)
  const start = async (overwrite = false) => {
    const look = ok(await s.transfers.lookUpload(s.id, dest, [local]))
    ok(await s.transfers.start(s.id, look.ticket, overwrite ? look.same.map(({ key }) => ({ key, do: 'overwrite' as const })) : []))
  }
  return { s, local, dest, start }
}

test('올리다 끊기면 멈춰 두고, 이어 올리면 올린 데부터 한다', { skip }, async (t) => {
  const { s, local, dest, start } = await upload(t)
  await start()
  await cutAt(s, SIZE / 2)
  assert.deepEqual([line(s).state, line(s).auto], ['paused', true])
  const before = s.proxy!.moved.up
  s.transfers.resume(line(s).id)
  await resumed(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(join(dest, 'big')), sha(local))
  assert.deepEqual(readdirSync(dest), ['big'])
  assert.ok(s.proxy!.moved.up - before < SIZE / 2 + 4 * MB, `다시 올린 양 ${s.proxy!.moved.up - before}`)
})

test('덮어쓰다 올리는 중에 끊겨도 이어 올려 덮는다', { skip }, async (t) => {
  const { s, local, dest, start } = await upload(t)
  writeFileSync(join(dest, 'big'), 'old')
  await start(true)
  await cutAt(s, SIZE / 2)
  const before = s.proxy!.moved.up
  s.transfers.resume(line(s).id)
  await resumed(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(join(dest, 'big')), sha(local))
  assert.deepEqual(readdirSync(dest), ['big'])
  assert.ok(s.proxy!.moved.up - before < SIZE / 2 + 4 * MB, `다시 올린 양 ${s.proxy!.moved.up - before}`)
})

test('받다 끊기면 이어 받고, 받은 것을 다시 받지 않는다', { skip }, async (t) => {
  const s = await boxed(t, options, { slow })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await cutAt(s, SIZE / 2)
  const before = s.proxy!.moved.down
  s.transfers.resume(line(s).id)
  await resumed(s)
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.deepEqual(s.files(), ['big'])
  assert.ok(s.proxy!.moved.down - before < SIZE / 2 + 4 * MB, `다시 받은 양 ${s.proxy!.moved.down - before}`)
})

test('전송 연결만 끊기면 누르지 않아도 잠시 뒤에 이어서 한다. 다섯 번 거듭 끊겨도', { skip, timeout: 150_000 }, async (t) => {
  const s = await boxed(t, { ...options, online: () => true, retryMs: [50, 100, 200], retryResetBytes: 2 * MB }, { slow })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  const before = s.proxy!.moved.down
  ok(await s.transfers.start(s.id, look.ticket, []))
  for (let n = 1; n <= 5; n++) {
    await until(() => line(s).state === 'running' && line(s).bytesDone >= n * 3 * MB, `${n}번째 끊기 전`)
    const done = line(s).bytesDone
    s.proxy!.cut()
    await until(() => line(s).state !== 'running', '끊김')
    // 막대는 뒤로 가지 않는다(답이 오던 것만큼은 다시 받는다)
    assert.ok(line(s).bytesDone > done - 4 * MB, `${n}: ${done} → ${line(s).bytesDone}`)
  }
  await until(() => line(s).state === 'done', '다 받음', 20_000)
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.ok(s.proxy!.moved.down - before < SIZE + 16 * MB, `받은 양 ${s.proxy!.moved.down - before}`)
})

test('스스로 다시 하다 로그인이 거절되면 정한 횟수만 해 보고 멈춰서 기다린다', { skip }, async (t) => {
  const s = await boxed(t, { ...options, online: () => true, retryMs: [50, 100, 200] }, { slow })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => line(s).bytesDone >= 2 * MB, '옮기는 중')
  const good = readFileSync(s.server.key.path)
  writeFileSync(s.server.key.path, makeKey().private)
  const before = s.proxy!.accepted()
  s.proxy!.cut()
  await new Promise((done) => setTimeout(done, 2500))
  assert.deepEqual([line(s).state, line(s).auto, s.proxy!.accepted() - before, s.awake.held], ['paused', true, 3, 0])
  // 조회 연결이 다시 연결됐다
  writeFileSync(s.server.key.path, good)
  s.transfers.connected(s.id)
  await until(() => line(s).state === 'done', '다 받음', 20_000)
  assert.equal(sha(s.local('big')), sha(s.at('big')))
})

test('실패한 파일이 있는 줄은 그 파일만 다시 한다', { skip }, async (t) => {
  const s = await boxed(t, options, {})
  mkdirSync(s.at('d'))
  for (const name of ['a', 'b', 'c']) writeFileSync(s.at('d', name), name)
  chmodSync(s.at('d', 'b'), 0)
  const look = ok(await s.transfers.look(s.id, [s.at('d')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await s.settled()
  assert.deepEqual([line(s).state, line(s).left, line(s).filesDone], ['stopped', 1, 2])
  chmodSync(s.at('d', 'b'), 0o644)
  // 다시 받았는지 보게, 이미 받은 것을 지운다
  rmSync(s.local('d', 'a'))
  s.transfers.resume(line(s).id)
  await resumed(s)
  assert.deepEqual([line(s).state, line(s).left, line(s).message, line(s).filesDone, line(s).bytesDone], ['done', undefined, undefined, 3, 3])
  assert.deepEqual(s.files(), ['d', 'd/b', 'd/c'])
})

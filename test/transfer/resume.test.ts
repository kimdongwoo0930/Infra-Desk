// 끊긴 전송을 이어서 한다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { boxed } from './setup'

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
  await until(() => line(s).state === 'paused', '멈춤')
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
  await s.settled()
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
  await s.settled()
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
  await s.settled()
  assert.deepEqual([line(s).state, line(s).message], ['done', undefined])
  assert.equal(sha(s.local('big')), sha(s.at('big')))
  assert.deepEqual(s.files(), ['big'])
  assert.ok(s.proxy!.moved.down - before < SIZE / 2 + 4 * MB, `다시 받은 양 ${s.proxy!.moved.down - before}`)
})

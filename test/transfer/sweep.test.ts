// 이어 하지 않는 줄의 임시 파일은 서버가 연결돼 있으면 바로 치운다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { tempDir } from '../helpers/temp'
import { until } from '../helpers/pool'
import { boxed } from './setup'

const MB = 1024 * 1024
const skip = skipBoxed

/** 올리다가 끄고 다시 켠다. overwrite면 덮어쓰기(나만 들어가는 폴더에 올린다) */
async function reopened(t: TestContext, overwrite: boolean) {
  const s = await boxed(t, { resumeMin: MB }, { slow: { rate: 2 * MB } })
  const options = { dataDir: s.dir, saveMs: 50, resumeMin: MB, online: () => true, idleMs: () => 60_000 }
  const app = s.reopen(options)
  t.after(() => app.closeAll())
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(8 * MB))
  if (overwrite) writeFileSync(s.at('big'), 'old')
  const look = ok(await app.lookUpload(s.id, s.at(), [local]))
  ok(await app.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  await until(() => app.list()[0]!.bytesDone > 2 * MB, '올리는 중', 20_000)
  app.closeAll()
  await app.idle()
  const ours = (): string[] => readdirSync(s.at()).filter((name) => name.startsWith('.infradesk-'))
  assert.equal(ours().length, 1)
  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  return { s, again, ours }
}

for (const overwrite of [false, true]) {
  const what = overwrite ? '덮어쓰기' : '새 파일'

  test(`껐다 켠 ${what} 줄을 취소하면 바로 치운다`, { skip, timeout: 60_000 }, async (t) => {
    const { again, ours } = await reopened(t, overwrite)
    again.cancel(again.list()[0]!.id)
    await until(() => ours().length === 0, '치움', 10_000)
  })

  test(`껐다 켠 ${what} 줄을 둔 채 서버를 지우면 지우기 전에 치운다`, { skip, timeout: 60_000 }, async (t) => {
    const { s, again, ours } = await reopened(t, overwrite)
    await again.removing(s.id)
    assert.deepEqual(ours(), [])
  })
}

test('끊긴 동안 취소한 것은 다시 연결되면 치운다', { skip, timeout: 60_000 }, async (t) => {
  let online = true
  const s = await boxed(t, { resumeMin: MB, online: () => online, idleMs: () => 60_000 }, { slow: { rate: 2 * MB } })
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(8 * MB))
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  const line = () => s.transfers.list()[0]!
  await until(() => line().bytesDone > 2 * MB, '올리는 중', 20_000)
  online = false
  s.proxy!.cut()
  await until(() => line().state === 'paused', '멈춤', 20_000)
  s.transfers.cancel(line().id)
  const ours = (): string[] => readdirSync(s.at()).filter((name) => name.startsWith('.infradesk-'))
  assert.equal(ours().length, 1)
  online = true
  s.transfers.connected(s.id)
  await until(() => ours().length === 0, '치움', 10_000)
})

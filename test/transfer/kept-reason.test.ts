// 못 옮긴 파일의 까닭과 자리는 껐다 켜도 남고, undefined가 화면에 나가지 않는다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { detailText, detailTitle } from '../../src/renderer/src/features/transfer/format'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'
import { stops } from './stuck'

const MB = 1024 * 1024
const skip = skipBoxed || process.getuid?.() === 0

for (const broken of [false, true]) {
  test(broken ? '적어 둔 까닭이 이상하면 버리고, 까닭 없이도 말이 된다' : '껐다 켠 멈춤 줄이 못 옮긴 수와 까닭과 자리를 보인다', { skip, timeout: 150_000 }, async (t) => {
    const s = await boxed(t, {}, { slow: { rate: 2 * MB } })
    const options = { dataDir: s.dir, saveMs: 50 }
    const app = s.reopen(options)
    t.after(() => app.closeAll())
    const from = join(s.into, 'two')
    mkdirSync(from)
    for (const name of ['a1', 'a2']) {
      writeFileSync(join(from, name), 'x')
      chmodSync(join(from, name), 0o000)
    }
    writeFileSync(join(from, 'z'), randomBytes(6 * MB))
    const look = ok(await app.lookUpload(s.id, s.at(), [from]))
    ok(await app.start(s.id, look.ticket, []))
    await until(() => app.list()[0]!.failures?.length === 2 && app.list()[0]!.bytesDone > MB, '둘이 실패하고 큰 것을 올리는 중', 20_000)
    app.closeAll()
    await app.idle()
    if (broken) {
      const state = join(s.dir, 'transfers', 'state.json')
      const saved = JSON.parse(readFileSync(state, 'utf8'))
      saved.lines[0].reason = 'undefined'
      saved.lines[0].failures = ['a\u0007', 'undefined', 'x'.repeat(5000), 7]
      writeFileSync(state, JSON.stringify(saved))
    }

    const again = s.reopen(options)
    t.after(() => again.closeAll())
    await again.loaded
    const line = () => again.list()[0]!
    assert.equal(line().state, 'paused')
    assert.equal(line().before?.failed, 2)
    const shown = detailText(line(), undefined)
    assert.match(shown, /^멈춤 · 2개 실패 · /)
    const title = detailTitle(line(), shown)
    assert.doesNotMatch(title, /undefined/)
    if (broken) assert.equal(line().failures, undefined)
    else assert.deepEqual(title.split('\n').slice(-2).sort(), ['a1', 'a2'])

    again.resume(line().id)
    await until(() => line().state === 'stopped', '끝', 30_000)
    assert.match(line().message!, /^파일 2개를 올리지 못했어요\. /)
    assert.doesNotMatch(line().message!, /undefined/)
    assert.equal(line().before, undefined)
  })
}

test('멈춘 사이 크기가 바뀐 파일을 처음부터 다시 하면 막대는 새 크기다', { skip, timeout: 150_000 }, async (t) => {
  for (const size of [3 * MB, 9 * MB]) {
    const s = await boxed(t, { resumeMin: MB, idleMs: () => 60_000 }, { slow: { rate: 4 * MB } })
    const local = join(s.into, 'big')
    writeFileSync(local, randomBytes(6 * MB))
    const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
    ok(await s.transfers.start(s.id, look.ticket, []))
    const line = () => s.transfers.list()[0]!
    await until(() => line().bytesDone > 3 * MB, '올리는 중', 20_000)
    s.proxy!.cut()
    await stops(() => line().state === 'paused', '멈춤')
    writeFileSync(local, randomBytes(size))
    s.transfers.resume(line().id)
    await until(() => line().state === 'asking', '물음', 20_000)
    s.transfers.resume(line().id, 'source')
    await until(() => line().state === 'done', '끝', 20_000)
    assert.deepEqual([line().bytes, line().bytesDone], [size, size])
  }
})

test('끊긴 동안 고른 업로드는 연결이 끊겼다고 말한다', { skip, timeout: 150_000 }, async (t) => {
  let down = false
  const s = await boxed(t)
  const app = s.reopen({ connect: async (server, signal) => (down ? { ok: false, message: '' } as never : s.connect(server, signal)) })
  t.after(() => app.closeAll())
  down = true
  writeFileSync(join(s.into, 'one'), 'x')
  const looked = await app.lookUpload(s.id, s.at(), [join(s.into, 'one')])
  assert.deepEqual(looked, { ok: false, code: 'disconnected', message: '연결이 끊겼어요' })
})

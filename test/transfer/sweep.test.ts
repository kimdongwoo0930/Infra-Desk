// 이어 하지 않는 줄의 임시 파일은 서버가 연결돼 있으면 바로 치운다. 상자 서버와 임시 폴더만
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { boundTo } from '../../src/main/ssh/files/bound'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { tempDir } from '../helpers/temp'
import { until } from '../helpers/pool'
import { namesUnder } from '../helpers/tree'
import { boxed } from './setup'
import { stops } from './stuck'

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

  test(`껐다 켠 ${what} 줄을 취소하면 바로 치운다`, { skip, timeout: 150_000 }, async (t) => {
    const { again, ours } = await reopened(t, overwrite)
    again.cancel(again.list()[0]!.id)
    await until(() => ours().length === 0, '치움', 10_000)
  })

  test(`껐다 켠 ${what} 줄을 둔 채 서버를 지우면 지우기 전에 치운다`, { skip, timeout: 150_000 }, async (t) => {
    const { s, again, ours } = await reopened(t, overwrite)
    await again.removing(s.id)
    assert.deepEqual(ours(), [])
  })
}

test('끊긴 동안 취소한 것은 다시 연결되면 치운다', { skip, timeout: 150_000 }, async (t) => {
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
  await stops(() => line().state === 'paused', '멈춤', 20_000)
  s.transfers.cancel(line().id)
  const ours = (): string[] => readdirSync(s.at()).filter((name) => name.startsWith('.infradesk-'))
  assert.equal(ours().length, 1)
  online = true
  // 끊긴 파일의 정리가 끝나야 치울 것으로 적힌다. 그보다 먼저 온 연결은 지나가고 다음 연결 때 치운다
  for (let n = 0; n < 20 && ours().length; n++) {
    s.transfers.connected(s.id)
    await new Promise((done) => setTimeout(done, 500))
  }
  assert.equal(ours().length, 0, '치움')
})

test('끊긴 직후 정리하기 전에 취소하고 바로 다시 연결돼도, 그 정리가 끝나면 치운다', { skip, timeout: 150_000 }, async (t) => {
  const s = await boxed(t, { resumeMin: MB, online: () => true, idleMs: () => 60_000 }, { slow: { rate: 2 * MB } })
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(8 * MB))
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  const line = () => s.transfers.list()[0]!
  await until(() => line().bytesDone > 2 * MB, '올리는 중', 20_000)
  const ours = (): string[] => readdirSync(s.at()).filter((name) => name.startsWith('.infradesk-'))
  assert.equal(ours().length, 1)
  // 도는 파일이 끊긴 것을 알기 전에 취소와 다시 연결이 온다. 다시 연결은 이 한 번뿐이다
  s.proxy!.cut()
  s.transfers.cancel(line().id)
  s.transfers.connected(s.id)
  await until(() => ours().length === 0, '치움', 15_000)
})

test('덮어쓰는 글이 서버에서 도는 동안에는, 다시 켠 앱이 그 폴더의 임시 파일을 치우지 않는다', { skip, timeout: 150_000 }, async (t) => {
  const s = await boxed(t, { retryMs: [60_000], idleMs: () => 60_000 }, { bin: true, slow: {} })
  // 덮는 글 둘(첫 파일 하나, 그사이 모인 나머지)을 저마다 첫 파일에서 붙든다
  const box = s.server.box
  const hold = [join(box, 'hold1'), join(box, 'hold2')]
  mkdirSync(join(box, 'bin'), { recursive: true })
  const cat = join(box, 'bin', 'cat')
  // 덮는 글은 임시 폴더(cat의 지금 폴더)의 run에 pid를 적는다. 그것으로 첫 글과 다음 글을 가른다
  const block = (flag: string): string => `/bin/dd bs=1000 count=1 2>/dev/null; while [ -e "${flag}" ]; do /bin/sleep 0.05; done; exec /bin/cat`
  writeFileSync(cat, `#!/bin/sh
[ $# -gt 0 ] && exec /bin/cat "$@"
if [ -e "${hold[0]}" ] && /bin/mkdir "${box}/seen0" 2>/dev/null; then /bin/cp ./run "${box}/first"; ${block(hold[0]!)}; fi
if [ -e "${hold[1]}" ] && ! /usr/bin/cmp -s ./run "${box}/first" && /bin/mkdir "${box}/seen1" 2>/dev/null; then ${block(hold[1]!)}; fi
exec /bin/cat
`)
  chmodSync(cat, 0o755)
  const names = ['a', 'b', 'c', 'd', 'e', 'f']
  const local = join(tempDir(), 'site')
  mkdirSync(local)
  mkdirSync(s.at('site'))
  for (const name of names) {
    writeFileSync(s.at('site', name), 'O'.repeat(5000))
    writeFileSync(join(local, name), name.repeat(5000))
  }
  // 한 글에 셋까지. 부하가 있어도 첫 글에 다 들어가지 않아 둘째 글이 있다
  const options = { dataDir: s.dir, saveMs: 50, online: () => true, idleMs: () => 60_000, replaceMax: 3 }
  const app = s.reopen(options)
  t.after(() => app.closeAll())
  await app.loaded
  for (const flag of hold) writeFileSync(flag, '')
  const look = ok(await app.lookUpload(s.id, s.at(), [local]))
  ok(await app.start(s.id, look.ticket, look.same.map((one) => ({ key: one.key, do: one.canMerge ? ('merge' as const) : ('overwrite' as const) }))))
  const temps = (): number => namesUnder(s.at()).filter((name) => /[\\/]infradesk-[0-9a-f]{24}$/.test(name)).length
  const size = (name: string): number => statSync(s.at('site', name)).size
  await until(() => temps() === names.length && names.some((name) => size(name) === 1000), '첫 글', 20_000)
  // 올린 것이 모두 다음 글의 줄에 설 때까지
  await until(() => app.list()[0]!.bytesDone === app.list()[0]!.bytes, '다 올림', 20_000)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  const first = names.find((name) => size(name) === 1000)!
  rmSync(hold[0]!)
  await until(() => names.some((name) => name !== first && size(name) === 1000), '둘째 글', 20_000)
  app.cancel(app.list()[0]!.id)
  app.closeAll()
  await app.idle()
  // 도는 글에 든 파일. 앱이 꺼지며 그 글을 적었다
  const script = s.logged.findLast((command) => command.includes('( put '))!
  const sent = [...script.matchAll(/\( put '[^']+' '[^']*\/site\/([a-f])'/g)].map((one) => one[1]!)
  assert.ok(sent.length > 1 && !sent.includes(first), `둘째 글에 둘 넘게 (${sent.join()})`)
  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  again.connected(s.id)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  rmSync(hold[1]!)
  // 글에 든 파일은 모두 새 내용이 된다
  const old = (): string[] => sent.filter((name) => readFileSync(s.at('site', name), 'utf8') !== name.repeat(5000))
  await until(() => old().length === 0, `덮이지 않음 ${old().join()}`, 20_000)
  again.connected(s.id)
  await until(() => !namesUnder(s.at()).some((name) => name.includes('infradesk-')), '치움', 10_000)
})

test('주소를 고친 서버는 옛 주소에 남긴 것 때문에 연결하지 않는다', { skip, timeout: 150_000 }, async (t) => {
  let online = true
  const s = await boxed(t, { resumeMin: MB, retryMs: [60_000], online: () => online, idleMs: () => 60_000 }, { slow: { rate: 2 * MB } })
  const local = join(tempDir(), 'big')
  writeFileSync(local, randomBytes(8 * MB))
  const look = ok(await s.transfers.lookUpload(s.id, s.at(), [local]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  const line = () => s.transfers.list()[0]!
  await until(() => line().bytesDone > 2 * MB, '올리는 중', 20_000)
  online = false
  s.proxy!.cut()
  await stops(() => line().state === 'paused', '멈춤', 20_000)
  s.transfers.cancel(line().id)
  const { groupId, port, user, auth, name, source } = s.data.servers.get(s.id)!
  await s.data.servers.update(s.id, { groupId, name, port, user, auth, source, host: 'localhost' })
  s.transfers.serversChanged()
  online = true
  const before = s.proxy!.accepted()
  for (let n = 0; n < 3; n++) {
    s.transfers.connected(s.id)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.equal(s.proxy!.accepted(), before)
})

test('지워지지 않는 임시 폴더 때문에 연결될 때마다 로그인하지 않는다. 죽은 글의 run은 지우고, 남긴 새 파일은 둔다', { skip, timeout: 180_000 }, async (t) => {
  const s = await boxed(t, {}, { slow: {} })
  const folder = (n: string, files: Record<string, string>): string => {
    const path = s.at(`.infradesk-${n.repeat(24)}`)
    mkdirSync(path, { mode: 0o700 })
    for (const [name, content] of Object.entries(files)) writeFileSync(join(path, name), content)
    return path
  }
  const newFile = `infradesk-${'e'.repeat(24)}`
  for (const [what, files, gone] of [
    ['남긴 새 파일', { [newFile]: 'new', [`${newFile}.began`]: '' }, false],
    // 없는 pid
    ['죽은 글', { run: '999999\n' }, true]
  ] as const) {
    const path = folder(gone ? 'b' : 'a', files)
    const dir = tempDir()
    mkdirSync(join(dir, 'transfers'))
    const spent = [[s.id, [[path, boundTo(s.data.servers.get(s.id)!)]]]]
    writeFileSync(join(dir, 'transfers', 'state.json'), JSON.stringify({ version: 1, left: [], spent, using: [], unsure: [], parts: [], lines: [] }))
    const app = s.reopen({ dataDir: dir, online: () => true, idleMs: () => 50 })
    t.after(() => app.closeAll())
    await app.loaded
    const before = s.proxy!.accepted()
    for (let n = 0; n < 5; n++) {
      app.connected(s.id)
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
    assert.equal(s.proxy!.accepted() - before, 1, what)
    assert.equal(existsSync(path), !gone, what)
    if (!gone) assert.equal(readFileSync(join(path, newFile), 'utf8'), 'new')
    app.closeAll()
  }
})

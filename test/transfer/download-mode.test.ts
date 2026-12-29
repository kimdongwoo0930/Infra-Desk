// 받은 것의 권한: 서버의 것을 따르되 이 PC의 umask나 있던 파일보다 남에게 더 열지 않는다. 받는 폴더는 임시 폴더
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { place } from '../../src/main/localFiles/partFile'
import { remoteNode } from '../../src/main/ssh/transfer/download/plan'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { cutAt, line, options, slow, SIZE } from './resume-setup'
import { boxed } from './setup'

const skip = skipBoxed || process.platform === 'win32'
const mode = (path: string): number => statSync(path).mode & 0o7777

/** 이 PC에서 새 파일이 보통 갖는 권한과, 거기에 허락하는 가장 넓은 것 */
const widestHere = (folder: string): number => {
  writeFileSync(join(folder, 'usual'), '')
  const usual = mode(join(folder, 'usual'))
  return usual | ((usual & 0o444) >> 2)
}

const make = (path: string, bits: number): void => {
  writeFileSync(path, 'x')
  chmodSync(path, bits)
}

test('새 파일과 폴더의 권한은 서버 것. 주인은 읽을 수 있고, umask보다 넓지 않고, setuid·setgid·sticky는 옮기지 않는다', { skip }, async (t) => {
  const s = await boxed(t)
  const allowed = widestHere(s.into)
  const files = { secret: 0o600, script: 0o700, run: 0o755, readonly: 0o444, shared: 0o666, suid: 0o4755, sgid: 0o2755, sticky: 0o1644 }
  for (const [name, bits] of Object.entries(files)) make(s.at(name), bits)
  mkdirSync(s.at('dir'))
  make(s.at('dir', 'tool'), 0o755)
  mkdirSync(s.at('dir', 'closed'))
  mkdirSync(s.at('dir', 'open'))
  chmodSync(s.at('dir', 'closed'), 0o500)
  chmodSync(s.at('dir', 'open'), 0o1777)
  chmodSync(s.at('dir'), 0o2750)
  // 임시 폴더를 먼저 지웠을 수 있다
  t.after(() => existsSync(s.at('dir', 'closed')) && chmodSync(s.at('dir', 'closed'), 0o700))
  // 이미 있는 폴더에 합치면 그 폴더는 그대로
  mkdirSync(s.at('had'))
  make(s.at('had', 'in'), 0o644)
  chmodSync(s.at('had'), 0o755)
  mkdirSync(s.local('had'))
  chmodSync(s.local('had'), 0o711)

  const look = ok(await s.transfers.look(s.id, [...Object.keys(files), 'dir', 'had'].map((name) => s.at(name))))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'merge' as const }))))
  assert.ok((await s.settled()).every((one) => one.state === 'done'))

  const got = Object.fromEntries([...Object.keys(files), 'dir', 'dir/tool', 'dir/closed', 'dir/open', 'had', 'had/in'].map((name) => [name, mode(s.local(name))]))
  const file = (bits: number): number => ((bits & 0o777 & allowed) | 0o400)
  assert.deepEqual(got, {
    ...Object.fromEntries(Object.entries(files).map(([name, bits]) => [name, file(bits)])),
    dir: (0o750 & allowed) | 0o700,
    'dir/tool': file(0o755),
    'dir/closed': 0o700,
    'dir/open': (0o777 & allowed) | 0o700,
    had: 0o711,
    'had/in': file(0o644)
  })
})

test('덮어쓰면 서버 것을 따르되 있던 파일보다 남에게 더 열지 않는다', { skip }, async (t) => {
  const s = await boxed(t)
  const cases: [string, number, number, number][] = [
    // 이름, 있던 것, 서버, 결과
    ['a', 0o600, 0o755, 0o700],
    ['b', 0o644, 0o755, 0o755],
    ['c', 0o644, 0o664, 0o644],
    ['d', 0o755, 0o644, 0o644],
    ['e', 0o660, 0o644, 0o640],
    ['f', 0o400, 0o644, 0o600],
    ['g', 0o644, 0o400, 0o400],
    ['h', 0o644, 0o4755, 0o755]
  ]
  for (const [name, before, server] of cases) {
    make(s.at(name), server)
    make(s.local(name), before)
  }
  const look = ok(await s.transfers.look(s.id, cases.map(([name]) => s.at(name))))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  assert.ok((await s.settled()).every((one) => one.state === 'done'))
  assert.deepEqual(cases.map(([name]) => [name, mode(s.local(name))]), cases.map(([name, , , result]) => [name, result]))
})

test('서버가 권한을 알려 주지 않으면 새 파일은 나만, 덮어쓰면 있던 것. 관리자 권한은 주인의 것만', { skip: process.platform === 'win32' }, async () => {
  const folder = realpathSync.native(tempDir())
  const put = async (name: string, how: Parameters<typeof place>[5], overwrite = false): Promise<number> => {
    const part = join(folder, `${name}.part`)
    make(part, 0o600)
    await place(folder, part, folder, name, overwrite ? 'overwrite' : 'fail', how)
    return mode(join(folder, name))
  }
  assert.equal(await put('unknown', {}), 0o600)
  make(join(folder, 'kept'), 0o640)
  assert.equal(await put('kept', {}, true), 0o640)
  make(join(folder, 'kept2'), 0o640)
  assert.equal(await put('kept2', { onlyMine: true }, true), 0o600)
  assert.equal(await put('admin-run', { server: 0o755, onlyMine: true }), 0o700)
  assert.equal(await put('admin-read', { server: 0o440, onlyMine: true }), 0o400)
  make(join(folder, 'kept3'), 0o755)
  assert.equal(await put('kept3', { server: 0o755, onlyMine: true }, true), 0o700)
})

test('계획의 폴더 권한은 0~0777의 정수만 받는다', () => {
  const raw = { name: 'd', path: '/srv/d', kind: 'dir', size: 0, modifiedAt: 0 }
  assert.equal(remoteNode.read(raw)?.mode, undefined)
  assert.equal(remoteNode.read({ ...raw, mode: 0 })?.mode, 0)
  assert.equal(remoteNode.read({ ...raw, mode: 0o777 })?.mode, 0o777)
  for (const bad of [0o1000, 0o4755, -1, 1.5, '755', null]) assert.equal(remoteNode.read({ ...raw, mode: bad }), undefined, String(bad))
})

for (const old of [false, true]) {
  test(old ? '앞의 판이 적은 restricted만 있는 줄은 이어 받아도 나만' : '이어 받으면 새로 연 때의 권한이 이긴다', { skip }, async (t) => {
    const s = await boxed(t, options, { slow })
    writeFileSync(s.at('big'), randomBytes(SIZE))
    chmodSync(s.at('big'), 0o600)
    const save = { dataDir: s.dir, saveMs: 50, ...options }
    const app = s.reopen(save)
    t.after(() => app.closeAll())
    const look = ok(await app.look(s.id, [s.at('big')]))
    ok(await app.start(s.id, look.ticket, []))
    await cutAt({ ...s, transfers: app }, SIZE / 2)
    app.closeAll()
    await app.idle()
    const state = join(s.dir, 'transfers', 'state.json')
    const saved = readFileSync(state, 'utf8')
    assert.match(saved, /"mode":384/)
    if (old) writeFileSync(state, saved.replace('"mode":384', '"restricted":true'))
    chmodSync(s.at('big'), 0o755)
    const next = s.reopen(save)
    t.after(() => next.closeAll())
    await next.loaded
    next.resume(line({ ...s, transfers: next }).id)
    await until(() => next.list()[0]!.state === 'done', '끝남', 20_000)
    assert.equal(mode(s.local('big')), old ? 0o600 : 0o755 & widestHere(s.into))
  })
}

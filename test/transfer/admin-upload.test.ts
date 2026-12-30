// 관리자 권한 업로드. 가짜 sudo의 절대 경로와 상자 서버, 임시 폴더만. 가짜라 권한은 안 오르므로,
// 'root는 쓸 수 있다'를 sudo가 시작하기 전에 권한을 풀어 흉내 낸다. 주인이 root인 것은 배포판 시험에서 본다
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createAdmin } from '../../src/main/ssh/admin/admin'
import type { Hands } from '../../src/main/ssh/transfer/hands'
import { protectedTargets } from '../../src/main/ssh/transfer/upload/rooted'
import { skipBoxed } from '../helpers/boxed-sshd'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { namesUnder } from '../helpers/tree'
import { resumed } from './resume-setup'
import { boxed } from './setup'
import { stops } from './stuck'

const skip = skipBoxed || process.getuid?.() === 0
const MB = 1024 * 1024

async function rooted(t: TestContext, mode: SudoMode = 'password', extra: Parameters<typeof boxed>[2] = {}) {
  const sudo = fakeSudo(mode)
  const admin = createAdmin({ sudo: sudo.path, log: { record: () => {} } })
  t.after(() => admin.forgetAll())
  /** 임시 폴더를 지우기 전에 권한을 돌려 둔다. 먼저 걸어야 먼저 돈다 */
  const undo: string[] = []
  t.after(() => undo.forEach((path) => void (existsSync(path) && chmodSync(path, 0o700))))
  const s = await boxed(t, { admin, idleMs: () => 60_000, resumeMin: MB }, extra)
  const server = () => s.data.servers.get(s.id)!
  const unlock = async (): Promise<void> => {
    const made = await s.connect(server(), new AbortController().signal)
    assert.ok(made.ok)
    t.after(() => made.connection.close())
    await admin.unlock(server(), made.connection, Buffer.from(sudo.password))
  }
  const pc = s.at('pc')
  const srv = s.at('srv')
  mkdirSync(pc)
  mkdirSync(srv)
  const write = (path: string, content: string | Buffer, perm = 0o644): string => {
    writeFileSync(path, content)
    chmodSync(path, perm)
    return path
  }
  /** 비밀번호가 맞은 뒤에 더 할 일 */
  const extras: string[] = []
  const hook = (more?: string): void => {
    if (more) extras.push(more)
    sudo.hook([...undo.map((one) => `[ -d '${one}' ] && chmod u+w '${one}'`), ...extras].join('\n'))
  }
  /** 사용자는 못 쓰고 root는 쓰는 것으로 흉내 낸다 */
  const shut = (path: string, perm = 0o555): string => {
    chmodSync(path, perm)
    undo.push(path)
    hook()
    return path
  }
  const line = () => s.transfers.list()[0]!
  const ended = () => until(() => !['waiting', 'running'].includes(line().state), `끝(${line().state})`, 20_000)
  const there = (): string[] => namesUnder(srv).sort()
  /** 다시 훑어 시작한다. 같은 이름은 덮는다 */
  const asAdmin = async (app = s.transfers): Promise<void> => {
    const look = ok(await app.lookAsAdmin(s.id))
    assert.equal(look.admin, true)
    ok(await app.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? ('merge' as const) : ('overwrite' as const) }))))
  }
  const look = (paths: string[], folder = srv) => s.transfers.lookUpload(s.id, folder, paths)
  return { s, admin, sudo, unlock, pc, srv, write, shut, hook, line, ended, there, asAdmin, look }
}

const modeOf = (path: string): number => statSync(path).mode & 0o7777
const code = (result: { ok: boolean; code?: string }): string => (result.ok ? 'ok' : result.code!)
const temps = (names: string[]): string[] => names.filter((name) => name.includes('infradesk'))

test('못 쓰는 폴더는 need-admin이고, 비밀번호를 받은 뒤 다시 훑어 올린다. 새 것은 남이 못 쓴다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, shut, line, ended, there, asAdmin, look } = await rooted(t)
  mkdirSync(join(pc, 'dir'))
  write(join(pc, 'dir', 'in'), 'in', 0o666)
  chmodSync(join(pc, 'dir'), 0o777)
  shut(srv)
  assert.equal(code(await look([join(pc, 'dir')])), 'need-admin')
  assert.equal(code(await s.transfers.lookAsAdmin(s.id)), 'need-admin')

  await unlock()
  await asAdmin()
  await ended()
  assert.deepEqual([line().state, line().admin, line().message], ['done', true, undefined])
  assert.deepEqual(there(), ['dir', 'dir/in'])
  assert.deepEqual([modeOf(join(srv, 'dir')) & 0o022, modeOf(join(srv, 'dir', 'in')) & 0o022], [0, 0])
})

test('묻지 않는 sudo여도 못 쓰는 폴더는 need-admin이다', { skip, timeout: 150_000 }, async (t) => {
  const { pc, srv, write, shut, look } = await rooted(t, 'nopasswd')
  write(join(pc, 'a'), 'a')
  shut(srv)
  assert.equal(code(await look([join(pc, 'a')])), 'need-admin')
})

test('남이 쓸 수 있는 폴더 아래로는 비밀번호를 묻기 전에 거절하고, sticky여도 올릴 폴더 자체면 거절한다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, shut, there, look } = await rooted(t)
  write(join(pc, 'a'), 'a')
  const open = join(srv, 'open')
  mkdirSync(join(open, 'in'), { recursive: true })
  shut(join(open, 'in'))
  chmodSync(open, 0o777)
  const refused = await look([join(pc, 'a')], join(open, 'in'))
  assert.deepEqual([code(refused), !refused.ok && refused.message], ['permission', `위의 폴더(${open})를 남이 바꿀 수 있어서 관리자 권한으로 하지 않았어요`])

  // 사용자에게는 닫히고 남에게는 열린 sticky 폴더
  const sticky = join(srv, 'sticky')
  mkdirSync(sticky)
  shut(sticky, 0o1557)
  assert.equal(code(await look([join(pc, 'a')], sticky)), 'permission')
  // 묻기 전에 거절한 것은 다시 훑을 것이 없다
  await unlock()
  assert.equal(code(await s.transfers.lookAsAdmin(s.id)), 'stale')
  chmodSync(sticky, 0o755)
  chmodSync(open, 0o755)
  assert.deepEqual(there(), ['open', 'open/in', 'sticky'])
})

test('합칠 폴더가 하나라도 남이 쓸 수 있으면 아무것도 만들지 않는다', { skip, timeout: 150_000 }, async (t) => {
  const { unlock, pc, srv, write, shut, line, ended, there, asAdmin, look } = await rooted(t)
  for (const name of ['fine', 'uploads']) {
    mkdirSync(join(pc, 'top', name), { recursive: true })
    write(join(pc, 'top', name, 'new'), name)
  }
  write(join(pc, 'top', 'first'), 'first')
  mkdirSync(join(srv, 'top', 'uploads'), { recursive: true })
  chmodSync(join(srv, 'top', 'uploads'), 0o777)
  shut(srv)
  assert.equal(code(await look([join(pc, 'top')])), 'need-admin')
  await unlock()
  await asAdmin()
  await ended()
  assert.deepEqual([line().state, line().message], ['stopped', '남이 바꿀 수 있는 폴더(uploads)가 있어서 관리자 권한으로 하지 않았어요'])
  assert.deepEqual(there(), ['top', 'top/uploads'])
})

test('덮지 않는 파일은 글자로 가리고, 서버에서 살펴보지 못하면 덮지 않는다', async () => {
  const hands = (stdout: (script: string) => string | undefined): Hands => ({
    session: { dead: false } as Hands['session'],
    root: { uid: 1000, home: '/home/me' },
    run: async (script) => {
      const out = stdout(script.script)
      return out === undefined ? { ok: false, code: 'refused' } : { ok: true, stdout: out, exit: 0 }
    }
  })
  const targets = ['/etc/passwd', '/etc/ssh/sshd_config', '/usr/local/bin/mine', '/srv/a'].map((path, index) => ({ index, path }))
  const done = (script: string): string => `${/infradesk-done-[0-9a-f]+/.exec(script)![0]}\ndeny 3\n${/infradesk-done-[0-9a-f]+/.exec(script)![0]}\n`
  assert.deepEqual([...(await protectedTargets(hands(done), targets, new AbortController().signal))].sort(), [0, 1, 3])
  await assert.rejects(protectedTargets(hands(() => undefined), targets, new AbortController().signal))
})

test("끝이 된 순간에 root의 임시 폴더가 없다. 왕복이 느려 root의 치우기가 늦어도", { skip, timeout: 150_000 }, async (t) => {
  const { unlock, pc, srv, write, shut, line, there, asAdmin, look } = await rooted(t, 'password', { slow: { delayMs: 80, rate: 2 * MB } })
  write(join(pc, 'conf'), 'new')
  write(join(srv, 'conf'), 'old')
  shut(srv)
  assert.equal(code(await look([join(pc, 'conf')])), 'need-admin')
  await unlock()
  await asAdmin()
  await until(() => line().state === 'done', `끝(${line().state})`, 30_000)
  assert.deepEqual(temps(there()), [])
})

test('남이 바꿀 수 있는 폴더의 링크를 고른 것은 거절한다. 내 폴더의 링크는 된다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, shut, line, ended, asAdmin, look } = await rooted(t)
  for (const name of ['etc', 'share', 'mine', 'mine/v1']) mkdirSync(join(srv, name))
  write(join(srv, 'etc', 'app.conf'), 'original')
  write(join(pc, 'app.conf'), 'uploaded')
  chmodSync(join(srv, 'share'), 0o777)
  symlinkSync('../etc', join(srv, 'share', 'www'))
  symlinkSync('v1', join(srv, 'mine', 'current'))
  shut(join(srv, 'etc'))
  shut(join(srv, 'mine', 'v1'))

  assert.equal(code(await look([join(pc, 'app.conf')], join(srv, 'share', 'www'))), 'need-admin')
  await unlock()
  const refused = await s.transfers.lookAsAdmin(s.id)
  // 링크가 든 폴더가 걸렸다. 고른 경로의 위다
  assert.deepEqual([code(refused), !refused.ok && refused.message], ['permission', `위의 폴더(${join(srv, 'share')})를 남이 바꿀 수 있어서 관리자 권한으로 하지 않았어요`])
  assert.equal(readFileSync(join(srv, 'etc', 'app.conf'), 'utf8'), 'original')

  // 앞의 sudo가 풀어 둔 것을 다시 닫는다
  chmodSync(join(srv, 'mine', 'v1'), 0o555)
  assert.equal(code(await look([join(pc, 'app.conf')], join(srv, 'mine', 'current'))), 'need-admin')
  await asAdmin()
  await ended()
  assert.deepEqual([line().state, readFileSync(join(srv, 'mine', 'v1', 'app.conf'), 'utf8')], ['done', 'uploaded'])
})

test('확인 창의 번호가 다르면 관리자로 훑지 않는다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, shut, look } = await rooted(t)
  mkdirSync(join(srv, 'a'))
  mkdirSync(join(srv, 'b'))
  write(join(pc, 'file'), 'x')
  shut(join(srv, 'a'))
  shut(join(srv, 'b'))
  const first = await look([join(pc, 'file')], join(srv, 'a'))
  const second = await look([join(pc, 'file')], join(srv, 'b'))
  assert.ok(!first.ok && !second.ok && first.asked !== second.asked)
  await unlock()
  assert.equal(code(await s.transfers.lookAsAdmin(s.id, first.asked)), 'stale')
  assert.equal(code(await s.transfers.lookAsAdmin(s.id, second.asked)), 'ok')
})

test('덮어쓰기는 내용만 바꾼다. 1시간·잠금 뒤에는 새 파일은 계속 가고 덮을 것은 임시를 둔 채 비밀번호를 기다린다', { skip, timeout: 150_000 }, async (t) => {
  const { s, admin, unlock, pc, srv, write, shut, line, ended, there, asAdmin, look } = await rooted(t, 'password', { slow: { rate: 2 * MB } })
  const big = randomBytes(1024 * 1024)
  mkdirSync(join(pc, 'top'))
  write(join(pc, 'top', 'kept'), big)
  write(join(pc, 'top', 'fresh'), 'fresh')
  mkdirSync(join(srv, 'top'))
  write(join(srv, 'top', 'kept'), 'old', 0o640)
  const inode = statSync(join(srv, 'top', 'kept')).ino
  shut(srv)
  assert.equal(code(await look([join(pc, 'top')])), 'need-admin')
  await unlock()
  await asAdmin()
  // 통로가 열린 뒤에 잠근다
  await until(() => line().bytesDone > 0, '옮기기 시작함', 20_000)
  admin.forget(s.id)
  await ended()
  assert.deepEqual([line().state, line().needsPassword, line().filesDone, line().auto], ['paused', true, 1, undefined])
  assert.equal(readFileSync(join(srv, 'top', 'kept'), 'utf8'), 'old')
  assert.equal(readFileSync(join(srv, 'top', 'fresh'), 'utf8'), 'fresh')
  assert.equal(temps(there()).length > 0, true)
  assert.equal(admin.silent(s.data.servers.get(s.id)!), false)

  assert.equal(code(s.transfers.resume(line().id, undefined, undefined, false)), 'need-admin')
  const moved = line().bytesDone
  await unlock()
  ok(s.transfers.resume(line().id, undefined, undefined, true))
  await resumed(s)
  assert.deepEqual([line().state, line().filesDone, line().bytesDone >= moved], ['done', 2, true])
  assert.ok(readFileSync(join(srv, 'top', 'kept')).equals(big))
  assert.deepEqual([statSync(join(srv, 'top', 'kept')).ino, modeOf(join(srv, 'top', 'kept'))], [inode, 0o640])
  await until(() => !temps(there()).length, '치움', 20_000)
})

test('옮기다 못 쓰는 파일은 canAdmin이고, 관리자로 바꾸면 남은 것만 다시 올린다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, sudo, pc, srv, write, line, ended, look } = await rooted(t)
  write(join(pc, 'locked'), 'new')
  const target = write(join(srv, 'locked'), 'old', 0o444)
  const found = ok(await look([join(pc, 'locked')]))
  ok(await s.transfers.start(s.id, found.ticket, found.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  await ended()
  assert.deepEqual([line().state, line().canAdmin, line().admin], ['stopped', true, undefined])

  sudo.hook(`chmod u+w '${target}'`)
  await unlock()
  ok(s.transfers.resume(line().id, undefined, undefined, true))
  await ended()
  assert.deepEqual([line().state, line().admin, readFileSync(target, 'utf8')], ['done', true, 'new'])
})

test('껐다 켠 관리자 줄은 비밀번호를 기억해도 창 없이 돌지 않는다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, shut, asAdmin } = await rooted(t, 'password', { slow: { rate: 4 * MB } })
  const big = write(join(pc, 'big'), randomBytes(6 * MB))
  shut(srv)
  const options = { dataDir: s.dir, saveMs: 50 }
  const app = s.reopen(options)
  t.after(() => app.closeAll())
  await app.loaded
  assert.equal(code(await app.lookUpload(s.id, srv, [big])), 'need-admin')
  await unlock()
  await asAdmin(app)
  await until(() => app.list()[0]!.bytesDone >= 2 * MB, '얼마쯤 올림', 20_000)
  app.closeAll()
  await app.idle()
  assert.ok(!readFileSync(join(s.dir, 'transfers', 'state.json'), 'utf8').includes('sudo-pass'))

  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  const line = () => again.list()[0]!
  assert.deepEqual([line().state, line().admin, line().auto], ['paused', true, undefined])
  assert.equal(code(again.resume(line().id)), 'need-admin')
  again.resumeAll(s.id)
  assert.deepEqual([line().state, line().needsPassword], ['paused', true])
  ok(again.resume(line().id, undefined, undefined, true))
  await until(() => line().state === 'done', `끝(${line().state})`, 20_000)
  assert.ok(readFileSync(join(srv, 'big')).equals(readFileSync(big)))
  await until(() => readdirSync(srv).length === 1, '치움', 20_000)
})

test('이어 하기 사이에 합칠 폴더가 남이 쓸 수 있게 바뀌면 멈춘다', { skip, timeout: 150_000 }, async (t) => {
  const { s, admin, unlock, pc, srv, write, shut, line, asAdmin, look } = await rooted(t, 'password', { slow: { rate: 4 * MB } })
  mkdirSync(join(pc, 'top'))
  write(join(pc, 'top', 'big'), randomBytes(6 * MB))
  mkdirSync(join(srv, 'top'))
  shut(srv)
  assert.equal(code(await look([join(pc, 'top')])), 'need-admin')
  await unlock()
  await asAdmin()
  await until(() => line().bytesDone >= 2 * MB, '얼마쯤 올림', 20_000)
  s.proxy!.cut()
  await stops(() => line().state === 'paused', '멈춤')
  chmodSync(join(srv, 'top'), 0o777)
  if (!admin.silent(s.data.servers.get(s.id)!)) await unlock()
  s.transfers.resume(line().id, undefined, undefined, true)
  await resumed(s)
  assert.deepEqual([line().state, line().message], ['stopped', '남이 바꿀 수 있는 폴더(top)가 있어서 관리자 권한으로 하지 않았어요'])
  assert.equal(existsSync(join(srv, 'top', 'big')), false)
})

test('관리자 덮어쓰기 중에 끊기면, 이어 할 때 서버의 글이 끝나기를 기다리고 두 글이 같이 쓰지 않는다', { skip, timeout: 180_000 }, async (t) => {
  const { s, admin, unlock, pc, srv, write, shut, hook, line, asAdmin, look } = await rooted(t, 'password', { slow: {} })
  const bin = join(s.server.box, 'bin')
  const flag = join(s.server.box, 'flag')
  const go = join(s.server.box, 'go')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nif [ -e "${flag}" ]; then /bin/rm "${flag}"; /bin/dd bs=1000 count=1 2>/dev/null; while [ ! -e "${go}" ]; do /bin/sleep 0.05; done; fi\nexec /bin/cat "$@"\n`, { mode: 0o755 })
  t.after(() => void (existsSync(s.server.box) && writeFileSync(go, '')))
  // root의 글은 PATH를 정해 놓고 돈다. 받는 글에서만 가짜 cat을 앞에 둔다
  hook(`case "$3" in *sftp-server*) ;; *) /usr/bin/sed 's|PATH=/usr/bin:|PATH=${bin}:/usr/bin:|' | "$@"; exit $? ;; esac`)
  const local = write(join(pc, 'conf'), 'A'.repeat(5000))
  const target = write(join(srv, 'conf'), 'O'.repeat(5000))
  writeFileSync(flag, '')
  shut(srv)
  assert.equal(code(await look([local])), 'need-admin')
  await unlock()
  await asAdmin()
  await until(() => statSync(target).size === 1000, '덮어쓰는 중', 20_000)
  s.proxy!.cut()
  await stops(() => line().state === 'paused', '멈춤')
  if (!admin.silent(s.data.servers.get(s.id)!)) await unlock()
  s.transfers.resume(line().id, undefined, undefined, true)
  await new Promise((done) => setTimeout(done, 2500))
  assert.deepEqual([statSync(target).size, line().state === 'done'], [1000, false])
  writeFileSync(go, '')
  await until(() => line().state === 'done', `덮음(${line().state} ${line().message})`, 30_000)
  assert.equal(readFileSync(target, 'utf8'), 'A'.repeat(5000))
})

test('일반 줄과 관리자 줄이 같이 돌아도 일반 줄은 root의 통로를 쓰지 않는다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, shut, hook, asAdmin, look } = await rooted(t, 'password', { slow: { rate: 8 * MB } })
  // root의 통로가 만든 것은 나만 읽게 된다. 어느 통로로 만들었는지 권한으로 안다
  hook('umask 077')
  const many = (name: string): string => {
    mkdirSync(join(pc, name))
    for (let n = 0; n < 6; n++) write(join(pc, name, `${n}`), randomBytes(MB / 2))
    return join(pc, name)
  }
  const [rootedFiles, plain] = [many('root'), many('plain')]
  const locked = join(srv, 'locked')
  const open = join(srv, 'open')
  mkdirSync(locked)
  mkdirSync(open)
  shut(locked)
  assert.equal(code(await look([rootedFiles], locked)), 'need-admin')
  await unlock()
  await asAdmin()
  const found = ok(await look([plain], open))
  ok(await s.transfers.start(s.id, found.ticket, []))
  const lines = await s.settled()
  assert.deepEqual(lines.map((one) => [one.state, one.admin]), [['done', true], ['done', undefined]])
  const modes = (dir: string): number[] => [...new Set(readdirSync(dir).map((name) => modeOf(join(dir, name))))]
  assert.deepEqual([modes(join(locked, 'root')), modes(join(open, 'plain'))], [[0o600], [0o644 & ~process.umask()]])
})

test('적어 둔 줄의 admin을 고쳐 넣어도, 이어 하기 전에 root의 검사가 먼저 돈다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write } = await rooted(t, 'password', { slow: { rate: 4 * MB } })
  const big = write(join(pc, 'big'), randomBytes(6 * MB))
  const open = join(srv, 'open')
  mkdirSync(open)
  chmodSync(open, 0o777)
  const options = { dataDir: s.dir, saveMs: 50 }
  const app = s.reopen(options)
  t.after(() => app.closeAll())
  await app.loaded
  const found = ok(await app.lookUpload(s.id, open, [big]))
  ok(await app.start(s.id, found.ticket, []))
  await until(() => app.list()[0]!.bytesDone >= 2 * MB, '얼마쯤 올림', 20_000)
  app.closeAll()
  await app.idle()
  const state = join(s.dir, 'transfers', 'state.json')
  const saved = JSON.parse(readFileSync(state, 'utf8')) as { lines: Record<string, unknown>[] }
  saved.lines[0]!['admin'] = true
  writeFileSync(state, JSON.stringify(saved))

  const again = s.reopen(options)
  t.after(() => again.closeAll())
  await again.loaded
  const line = () => again.list()[0]!
  assert.deepEqual([line().state, line().admin], ['paused', true])
  assert.equal(code(again.resume(line().id)), 'need-admin')
  await unlock()
  ok(again.resume(line().id, undefined, undefined, true))
  await until(() => line().state === 'stopped', `끝(${line().state})`, 20_000)
  assert.equal(line().message, '남이 바꿀 수 있는 폴더라서 관리자 권한으로 하지 않았어요')
  assert.equal(existsSync(join(open, 'big')), false)
})

test('폴더를 만들다 권한에 막힌 줄도 canAdmin이고, 관리자로 바꾸면 처음부터 다시 올려 파일이 빠지지 않는다', { skip, timeout: 150_000 }, async (t) => {
  const { s, unlock, pc, srv, write, hook, line, ended, there, look } = await rooted(t)
  mkdirSync(join(pc, 'top', 'sub', 'new'), { recursive: true })
  write(join(pc, 'top', 'a'), 'a')
  write(join(pc, 'top', 'sub', 'new', 'b'), 'b')
  const sub = join(srv, 'top', 'sub')
  mkdirSync(sub, { recursive: true })
  chmodSync(sub, 0o555)
  t.after(() => void (existsSync(sub) && chmodSync(sub, 0o755)))
  const found = ok(await look([join(pc, 'top')]))
  ok(await s.transfers.start(s.id, found.ticket, found.same.map(({ key }) => ({ key, do: 'merge' as const }))))
  await ended()
  assert.deepEqual([line().state, line().canAdmin, line().admin], ['stopped', true, undefined])
  // 어느 폴더에서 막혔는지. 전체 경로는 말풍선에
  assert.deepEqual([line().message, line().place], ['sub 폴더에 쓸 권한이 없어요', sub])

  hook(`chmod u+w '${sub}'`)
  await unlock()
  ok(s.transfers.resume(line().id, undefined, undefined, true))
  await ended()
  assert.deepEqual([line().state, line().admin, line().filesDone], ['done', true, 2])
  assert.deepEqual(there(), ['top', 'top/a', 'top/sub', 'top/sub/new', 'top/sub/new/b'])
})

test('관리자 창이 떠 있는 동안은 고르는 중이고, lookCancel이면 끝난다', { skip, timeout: 150_000 }, async (t) => {
  const { s, pc, srv, write, shut, look } = await rooted(t)
  write(join(pc, 'a'), 'a')
  shut(srv)
  assert.equal(code(await look([join(pc, 'a')])), 'need-admin')
  assert.equal(s.transfers.choosing(), 1)
  s.transfers.lookCancel(s.id)
  assert.equal(s.transfers.choosing(), 0)
  assert.equal(code(await s.transfers.lookAsAdmin(s.id)), 'stale')
})

// 상자 서버는 상자 밖의 내 폴더에 못 쓴다. 권한 비트는 있는데 거절되는 것이 맥의 보호와 같은 모양이다
test('맥이 막은 폴더는 need-admin이 아니라 그 까닭이다', { skip: skip || process.platform !== 'darwin', timeout: 150_000 }, async (t) => {
  const { pc, write, look, there } = await rooted(t)
  write(join(pc, 'a'), 'a')
  const outside = tempDir()
  const result = await look([join(pc, 'a')], outside)
  assert.deepEqual([code(result), !result.ok && result.message], ['mac-protected', '맥이 이 폴더를 보호하고 있어요'])
  assert.deepEqual([readdirSync(outside), there()], [[], []])
})

// 업로드를 진짜 sshd로. 서버는 상자(임시 폴더) 밖에 쓰지 못한다. 올릴 것(이 PC)도 상자 안의 임시 폴더에 둔다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DownloadLook, NameAnswer, Transfer } from '../../src/shared/models/transfer'
import { ok } from '../helpers/files'
import { skipBoxed } from '../helpers/boxed-sshd'
import { until } from '../helpers/pool'
import { unixModes } from '../helpers/temp'
import { namesUnder } from '../helpers/tree'
import { boxed } from './setup'

const skip = skipBoxed
type Answers = (look: DownloadLook) => NameAnswer[]

/** pc: 올릴 것, srv: 받는 폴더 */
async function ready(t: TestContext, ...args: Parameters<typeof boxed> extends [unknown, ...infer R] ? R : never) {
  const s = await boxed(t, ...args)
  const pc = s.at('pc')
  const srv = s.at('srv')
  mkdirSync(pc)
  mkdirSync(srv)
  const write = (path: string, content: string | Buffer, mode?: number): string => {
    writeFileSync(path, content)
    if (mode !== undefined) chmodSync(path, mode)
    return path
  }
  const look = async (paths: string[], folder = srv): Promise<DownloadLook> => ok(await s.transfers.lookUpload(s.id, folder, paths))
  const up = async (paths: string[], answers: Answers = () => [], folder = srv): Promise<Transfer[]> => {
    const found = await look(paths, folder)
    ok(await s.transfers.start(s.id, found.ticket, answers(found)))
    return s.settled()
  }
  /** 서버의 폴더 아래 모든 것. 남은 임시 파일을 본다 */
  const there = (): string[] => namesUnder(srv).sort()
  return { ...s, pc, srv, write, look, up, there }
}

const temps = (names: string[]): string[] => names.filter((name) => name.includes('.infradesk-'))
const read = (path: string): string => readFileSync(path, 'utf8')
const modeOf = (path: string): number => statSync(path).mode & 0o777
const states = (lines: Transfer[]): unknown[] => lines.map((line) => [line.name, line.state, line.message])
const overwriteAll: Answers = (look) => look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))

test('폴더를 올린다: 한글 이름은 NFC로, 권한과 수정한 때는 scp처럼, 링크·특수 파일·.DS_Store는 뺀다', { skip }, async (t) => {
  const s = await ready(t)
  const top = join(s.pc, '사진'.normalize('NFD'))
  mkdirSync(join(top, '안', '빈'), { recursive: true })
  s.write(join(top, '한글.txt'.normalize('NFD')), 'ko', 0o644)
  s.write(join(top, 'run.sh'), 'sh', 0o755)
  s.write(join(top, '.env'), 'secret', 0o600)
  s.write(join(top, 'all'), 'all', 0o666)
  s.write(join(top, '안', 'empty'), '', 0o644)
  s.write(join(top, '.DS_Store'), 'finder')
  symlinkSync('/etc/hosts', join(top, 'link'))
  execFileSync('mkfifo', [join(top, 'pipe')])
  utimesSync(join(top, 'run.sh'), 1_600_000_000, 1_600_000_000)

  const look = await s.look([top])
  assert.deepEqual([look.files, look.skipped, look.same], [5, { links: 1, special: 1, badName: 0, denied: 0 }, []])
  // 화면으로 가는 값에 이 PC의 경로가 없다
  assert.ok(!JSON.stringify(look).includes(s.pc))
  ok(await s.transfers.start(s.id, look.ticket, []))
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.direction, line!.name, line!.filesDone, line!.bytesDone], ['done', 'upload', '사진'.normalize('NFC'), 5, 13])
  assert.deepEqual(s.there(), ['사진', '사진/.env', '사진/all', '사진/run.sh', '사진/안', '사진/안/empty', '사진/안/빈', '사진/한글.txt'].map((name) => name.normalize('NFC')).sort())
  const at = (...names: string[]): string => join(s.srv, '사진', ...names)
  const umask = process.umask()
  for (const [name, mode] of [['run.sh', 0o755], ['.env', 0o600], ['all', 0o666], ['한글.txt', 0o644]] as const) assert.equal(modeOf(at(name)), mode & ~umask, name)
  assert.equal(statSync(at('run.sh')).mtimeMs, 1_600_000_000_000)
  assert.ok(!JSON.stringify(s.told).includes(s.pc))
  assert.equal(s.awake.held, 0)
})

test('직접 고른 링크는 따라간다. 여럿을 고르면 줄이 하나씩이고, 같은 이름끼리는 번호를 붙인다', { skip }, async (t) => {
  const s = await ready(t)
  mkdirSync(join(s.pc, 'a'))
  mkdirSync(join(s.pc, 'b'))
  const one = s.write(join(s.pc, 'a', 'x.txt'), 'one')
  const two = s.write(join(s.pc, 'b', 'x.txt'), 'two')
  symlinkSync(one, join(s.pc, 'ln'))
  const lines = await s.up([one, two, join(s.pc, 'ln')])
  assert.deepEqual(states(lines), [['x.txt', 'done', undefined], ['x (1).txt', 'done', undefined], ['ln', 'done', undefined]])
  assert.deepEqual([read(join(s.srv, 'x.txt')), read(join(s.srv, 'x (1).txt')), read(join(s.srv, 'ln')), lstatSync(join(s.srv, 'ln')).isFile()], ['one', 'two', 'one', true])
})

test('이름이 너무 길면: 위에서 고른 것은 까닭, 폴더 안의 것은 수에', { skip: skip || process.platform !== 'darwin' }, async (t) => {
  const s = await ready(t)
  const long = '가'.repeat(90)
  const file = s.write(join(s.pc, long), 'x')
  const refused = await s.transfers.lookUpload(s.id, s.srv, [file])
  assert.ok(!refused.ok && refused.code === 'invalid-name' && refused.message.startsWith('이름이 너무 길어요') && !refused.message.includes(s.pc))
  mkdirSync(join(s.pc, 'dir'))
  s.write(join(s.pc, 'dir', long), 'x')
  const look = await s.look([join(s.pc, 'dir')])
  assert.deepEqual([look.files, look.skipped.badName], [0, 1])
})

test('덮어쓰기는 서버의 그 파일에 옮겨 담는다: inode, 권한, 하드 링크가 그대로고 수정한 때는 이 PC의 것', { skip }, async (t) => {
  const s = await ready(t)
  // 서버에는 자모가 풀린 이름
  const target = s.write(join(s.srv, '보고.txt'.normalize('NFD')), 'old content here', 0o640)
  linkSync(target, join(s.srv, 'hard'))
  const before = statSync(target)
  const local = s.write(join(s.pc, '보고.txt'), 'new', 0o777)
  utimesSync(local, 1_500_000_000, 1_500_000_000)
  const look = await s.look([local])
  assert.deepEqual(look.same.map((same) => [same.name, same.canOverwrite, same.there.size, same.coming.size]), [['보고.txt'.normalize('NFD'), true, 16, 3]])
  ok(await s.transfers.start(s.id, look.ticket, overwriteAll(look)))
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.filesDone, line!.finishing], ['done', 1, undefined])
  const after = statSync(target)
  assert.deepEqual([read(target), read(join(s.srv, 'hard')), after.ino, after.uid, after.mode, after.mtimeMs], ['new', 'new', before.ino, before.uid, before.mode, 1_500_000_000_000])
  assert.deepEqual(s.there().length, 2)
  // 명령은 기록에 남고, 내용은 없다
  assert.equal(s.logged.length, 1)
  assert.ok(s.logged[0]!.includes('infradesk-') && !s.logged[0]!.includes('old content'))
})

test('대소문자를 가리지 않는 디스크의 서버에서는 대소문자만 다른 이름도 같은 이름이다', { skip }, async (t) => {
  const s = await ready(t)
  s.write(join(s.srv, 'Readme.md'), 'old')
  const local = s.write(join(s.pc, 'README.MD'), 'new')
  const look = await s.look([local])
  const insensitive = existsSync(join(s.srv, 'readme.MD'))
  assert.deepEqual(look.same.map((same) => same.name), insensitive ? ['Readme.md'] : [])
  ok(await s.transfers.start(s.id, look.ticket, overwriteAll(look)))
  await s.settled()
  assert.deepEqual(s.there(), insensitive ? ['Readme.md'] : ['README.MD', 'Readme.md'])
})

test('합치기: 안의 같은 이름은 답대로, 서버에만 있는 것은 그대로. 건너뛰기, 이름 바꾸기와 그 검사', { skip }, async (t) => {
  const s = await ready(t)
  mkdirSync(join(s.srv, 'd', 'sub'), { recursive: true })
  s.write(join(s.srv, 'd', 'only-server'), 's')
  s.write(join(s.srv, 'd', 'sub', 'same'), 'old')
  s.write(join(s.srv, 'skip.txt'), 'old')
  s.write(join(s.srv, 'ren.txt'), 'old')
  mkdirSync(join(s.pc, 'd', 'sub'), { recursive: true })
  s.write(join(s.pc, 'd', 'sub', 'same'), 'new')
  s.write(join(s.pc, 'd', 'sub', 'added'), 'added')
  const skipped = s.write(join(s.pc, 'skip.txt'), 'new')
  const renamed = s.write(join(s.pc, 'ren.txt'), 'new')
  const look = await s.look([join(s.pc, 'd'), skipped, renamed])
  const key = (path: string): number => look.same.find((same) => same.path === path)!.key
  const rename = key('ren.txt')
  for (const [name, message] of [['skip.txt', '이미 있는 이름이에요'], ['a/b', '이름에 /는 쓸 수 없어요'], ['가'.repeat(90), '이름이 너무 길어요'], ['fine', null]] as const) assert.equal(await s.transfers.checkName(s.id, look.ticket, rename, name), message, name)
  ok(await s.transfers.start(s.id, look.ticket, [{ key: key('d'), do: 'merge' }, { key: key('d/sub/same'), do: 'overwrite' }, { key: key('skip.txt'), do: 'skip' }, { key: rename, do: 'rename', name: 'ren2.txt' }]))
  const lines = await s.settled()
  assert.deepEqual(states(lines), [['d', 'done', undefined], ['ren2.txt', 'done', undefined]])
  assert.deepEqual(s.there(), ['d', 'd/only-server', 'd/sub', 'd/sub/added', 'd/sub/same', 'ren.txt', 'ren2.txt', 'skip.txt'])
  assert.deepEqual([read(join(s.srv, 'd', 'sub', 'same')), read(join(s.srv, 'skip.txt')), read(join(s.srv, 'ren.txt'))], ['new', 'old', 'old'])
})

test('올릴 폴더는 링크여도 된다. 쓸 수 없는 폴더, 없는 폴더는 훑을 때 알린다', { skip }, async (t) => {
  const s = await ready(t)
  const local = s.write(join(s.pc, 'f'), 'x')
  symlinkSync(s.srv, join(s.source, 'to-srv'))
  await s.up([local], () => [], join(s.source, 'to-srv'))
  assert.deepEqual(s.there(), ['f'])
  chmodSync(s.srv, 0o555)
  const locked = await s.transfers.lookUpload(s.id, s.srv, [local]).finally(() => chmodSync(s.srv, 0o755))
  assert.deepEqual(locked, { ok: false, code: 'permission', message: '이 폴더에 쓸 권한이 없어요' })
  assert.deepEqual(await s.transfers.lookUpload(s.id, join(s.source, 'none'), [local]), { ok: false, code: 'not-found', message: '서버의 폴더가 없어졌어요' })
})

test('비우기 전에 실패하면 원래 파일은 그대로고 임시 파일을 지운다(쓸 수 없음, 링크로 바뀜)', { skip }, async (t) => {
  const s = await ready(t)
  const locked = s.write(join(s.srv, 'locked'), 'old', 0o400)
  s.write(join(s.srv, 'swapped'), 'old')
  s.write(join(s.srv, 'victim'), 'victim')
  const paths = ['locked', 'swapped'].map((name) => s.write(join(s.pc, name), 'new'))
  const look = await s.look(paths)
  unlinkSync(join(s.srv, 'swapped'))
  symlinkSync('victim', join(s.srv, 'swapped'))
  ok(await s.transfers.start(s.id, look.ticket, overwriteAll(look)))
  const lines = await s.settled()
  assert.deepEqual(states(lines), [['locked', 'stopped', '쓸 수 없는 파일이라 덮어쓰지 않았어요'], ['swapped', 'stopped', '링크나 폴더라서 덮어쓰지 않았어요']])
  assert.deepEqual([read(locked), read(join(s.srv, 'victim')), temps(s.there())], ['old', 'victim', []])
  assert.deepEqual(lines.map((line) => line.bytesDone), [0, 0])
})

/** 'BROKEN'으로 시작하는 것을 옮기다가 조금 쓰고 실패하는 cat. 'WAIT'는 go가 생길 때까지 기다린다 */
function fakeCat(box: string): { go: () => void } {
  mkdirSync(join(box, 'bin'))
  const go = join(box, 'go')
  writeFileSync(join(box, 'bin', 'cat'), `#!/bin/sh\n[ $# -eq 0 ] || exec /bin/cat "$@"\nd=$(/bin/cat)\ncase $d in\nBROKEN*) printf x; exit 1;;\nWAIT*) while [ ! -e '${go}' ]; do sleep 0.05; done;;\nesac\nprintf '%s' "$d"\n`, { mode: 0o755 })
  return { go: () => writeFileSync(go, '') }
}

test('비운 뒤에 실패하면 임시 파일을 남기고 어디 있는지 알린다. 묶음의 나머지는 한다', { skip }, async (t) => {
  const s = await ready(t, {}, { bin: true })
  fakeCat(s.server.box)
  mkdirSync(join(s.srv, 'd'))
  mkdirSync(join(s.pc, 'd'))
  for (const name of ['a', 'b', 'c']) {
    s.write(join(s.srv, 'd', name), 'old')
    s.write(join(s.pc, 'd', name), name === 'b' ? 'BROKEN new' : `new ${name}`)
  }
  const [line] = await s.up([join(s.pc, 'd')], (look) => look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? 'merge' : 'overwrite' })))
  // 남긴 파일은 나만 들어가는 폴더 안에 있고 폴더도 둔다
  const left = temps(s.there())
  assert.equal(left.length, 3)
  assert.match(left[1]!, /^\.infradesk-[0-9a-f]{24}\/infradesk-[0-9a-f]{24}$/)
  // 비우기 시작했다는 표시가 같이 남는다
  assert.equal(left[2], `${left[1]}.began`)
  const kept = join(s.srv, left[1]!)
  if (unixModes) assert.equal(statSync(join(s.srv, left[0]!)).mode & 0o777, 0o700)
  assert.deepEqual([line!.state, line!.message, line!.filesDone], ['stopped', `덮어쓰다가 멈췄어요. 새 파일은 서버의 ${kept}에 온전히 있어요`, 2])
  assert.deepEqual([read(kept), read(join(s.srv, 'd', 'a')), read(join(s.srv, 'd', 'b')), read(join(s.srv, 'd', 'c'))], ['BROKEN new', 'new a', 'x', 'new c'])
  // 남긴 것은 다음 전송에서도 지우지 않는다
  await s.up([s.write(join(s.pc, 'next'), 'n')])
  assert.ok(existsSync(kept))
})

test('편집기가 저장 중인 파일은 끝나기를 기다렸다가 덮고, 끝내 안 끝나면 덮지 않는다', { skip }, async (t) => {
  let asks = 0
  let busy = 2
  const editing = {
    holds: () => true,
    writing: async (_server: unknown, _asker: unknown, targets: Iterable<string>) => (asks++, new Set(asks <= busy ? targets : []))
  }
  // 보낸 뒤에도 잡고 있다고 답하면 보내지 않는다
  let held = false
  const s = await ready(t, { replaceWait: { pollMs: 50, maxMs: 300 }, editing: { ...editing, holds: () => held || asks === 0 } })
  s.write(join(s.srv, 'a'), 'old')
  s.write(join(s.pc, 'a'), 'new')
  const [waited] = await s.up([join(s.pc, 'a')], overwriteAll)
  assert.deepEqual([waited!.state, read(join(s.srv, 'a')), asks], ['done', 'new', 3])
  s.write(join(s.srv, 'a'), 'old')
  asks = 0
  busy = Infinity
  const lines = await s.up([join(s.pc, 'a')], overwriteAll)
  assert.deepEqual([lines.at(-1)!.message, read(join(s.srv, 'a'))], ['앞의 덮어쓰기가 서버에서 아직 끝나지 않았어요', 'old'])
  held = true
  busy = 0
  const after = await s.up([join(s.pc, 'a')], overwriteAll)
  assert.deepEqual([after.at(-1)!.message, read(join(s.srv, 'a'))], ['앞의 덮어쓰기가 서버에서 아직 끝나지 않았어요', 'old'])
})

test('덮어쓰는 중에 취소하면 그 파일은 끝까지 하고, 아직 차례가 아닌 것은 하지 않는다', { skip }, async (t) => {
  const s = await ready(t, {}, { bin: true })
  const cat = fakeCat(s.server.box)
  s.write(join(s.srv, 'slow'), 'old')
  s.write(join(s.srv, 'later'), 'old')
  const slow = await s.look([s.write(join(s.pc, 'slow'), 'WAIT new')])
  const [first] = ok(await s.transfers.start(s.id, slow.ticket, overwriteAll(slow)))
  await until(() => s.transfers.list()[0]!.finishing === true, '덮어쓰기에 들어감')
  // 화면에도 알린다. 빨리 끝나는 덮어쓰기는 알리는 간격 안에 지나갈 수 있어서 붙잡아 둔 여기에서 본다
  await until(() => s.told.some((all) => all[0]?.finishing === true), '덮어쓰기에 들어갔다고 알림')
  const later = await s.look([s.write(join(s.pc, 'later'), 'new')])
  const [second] = ok(await s.transfers.start(s.id, later.ticket, overwriteAll(later)))
  await until(() => temps(s.there()).filter((path) => /\/infradesk-[0-9a-f]{24}$/.test(path)).length === 2, '둘째의 임시 파일')
  s.transfers.cancel(second!)
  s.transfers.cancel(first!)
  s.transfers.remove(first!)
  s.transfers.clearDone(s.id)
  assert.deepEqual([s.transfers.list().map((line) => [line.name, line.state, line.finishing]), s.transfers.running()], [[['slow', 'running', true]], 1])
  cat.go()
  // 덮어쓰기가 끝나고 폴더까지 치운 뒤에 끝 상태가 온다
  await until(() => s.transfers.list()[0]!.state === 'done', '덮어쓰기가 끝남')
  assert.deepEqual(temps(s.there()), [])
  // 마지막 파일이었으면 다 된 것이다
  assert.deepEqual([states(s.transfers.list()), read(join(s.srv, 'slow')), read(join(s.srv, 'later')), s.awake.held], [[['slow', 'done', undefined]], 'WAIT new', 'old', 0])
})

test('sftp만 되는 계정에서는 덮어쓰지 못한다. 새 파일은 올라간다', { skip: skip || process.platform !== 'darwin' }, async (t) => {
  const s = await ready(t, {}, { restricted: true })
  s.write(join(s.srv, 'have'), 'old')
  const lines = await s.up([s.write(join(s.pc, 'have'), 'new'), s.write(join(s.pc, 'fresh'), 'new')], overwriteAll)
  assert.deepEqual(states(lines), [['have', 'stopped', '이 서버에서는 덮어쓸 수 없어요'], ['fresh', 'done', undefined]])
  assert.deepEqual([read(join(s.srv, 'have')), s.there()], ['old', ['fresh', 'have']])
})

test('올리는 중에 취소하면 임시 파일을 지운다. 끊겨서 못 지운 것은 다음 전송 연결에서 지운다', { skip }, async (t) => {
  const s = await ready(t, {}, { slow: { rate: 1_000_000 } })
  const big = s.write(join(s.pc, 'big'), Buffer.alloc(5_000_000, 1))
  const begin = async (): Promise<number> => {
    const look = await s.look([big])
    const [id] = ok(await s.transfers.start(s.id, look.ticket, []))
    await until(() => (s.transfers.list().at(-1)?.bytesDone ?? 0) > 0, '올리기 시작')
    return id!
  }
  const id = await begin()
  s.transfers.cancel(id)
  await until(() => temps(s.there()).length === 0, '임시 파일이 지워짐')
  assert.deepEqual(s.there(), [])

  await begin()
  s.proxy!.cut()
  const lines = await s.settled()
  assert.deepEqual([lines.at(-1)!.state, lines.at(-1)!.auto], ['paused', true])
  assert.equal(temps(s.there()).length, 1)
  // 남이 만든 비슷한 이름은 건드리지 않는다
  s.write(join(s.srv, '.infradesk-000000000000000000000000'), 'not ours')
  await s.up([s.write(join(s.pc, 'small'), 'x')])
  await until(() => temps(s.there()).length === 1, '남긴 것이 지워짐')
  assert.deepEqual(s.there(), ['.infradesk-000000000000000000000000', 'small'])
})

test('느린 올림(1MB/s)에서 큰 파일 3개와 작은 파일 100개를 올려도 끊기지 않는다', { skip, timeout: 60_000 }, async (t) => {
  const s = await ready(t, {}, { slow: { rate: 1_000_000 } })
  const top = join(s.pc, 'many')
  mkdirSync(top)
  for (let n = 0; n < 100; n++) s.write(join(top, `s${n}`), Buffer.alloc(2048, n))
  const bigs = ['a', 'b', 'c'].map((name) => s.write(join(s.pc, name), Buffer.alloc(4_000_000, name)))
  const look = await s.look([...bigs, top])
  ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => s.transfers.list().every(({ state }) => state === 'done' || state === 'stopped'), '전송이 끝남', 40_000)
  const lines = s.transfers.list()
  assert.deepEqual(lines.map((line) => [line.state, line.message]), Array(4).fill(['done', undefined]))
  assert.equal(statSync(join(s.srv, 'c')).size, 4_000_000)
  assert.equal(temps(s.there()).length, 0)
})

test('올릴 것을 훑은 뒤 사이의 폴더가 링크로 바뀌면 밖의 파일을 올리지 않는다. 짧아진 것도 알린다', { skip }, async (t) => {
  const s = await ready(t)
  mkdirSync(join(s.pc, 'd', 'in'), { recursive: true })
  mkdirSync(join(s.pc, 'outside'))
  s.write(join(s.pc, 'd', 'in', 'f'), 'inside')
  s.write(join(s.pc, 'outside', 'f'), 'outside')
  const look = await s.look([join(s.pc, 'd')])
  renameSync(join(s.pc, 'd', 'in'), join(s.pc, 'd', 'was'))
  symlinkSync(join(s.pc, 'outside'), join(s.pc, 'd', 'in'))
  ok(await s.transfers.start(s.id, look.ticket, []))
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.message], ['stopped', '파일 1개를 올리지 못했어요. 고른 폴더 밖을 가리키는 링크가 있어요'])
  assert.deepEqual(s.there(), ['d', 'd/in'])
})

test('남은 공간은 새 크기 합에 덮어써서 커지는 만큼만 더해 본다', { skip }, async (t) => {
  let space = 0
  const s = await ready(t, { serverFree: async () => space })
  s.write(join(s.srv, 'big'), Buffer.alloc(3000))
  s.write(join(s.srv, 'shrink'), Buffer.alloc(9000))
  const paths = [s.write(join(s.pc, 'big'), Buffer.alloc(3100)), s.write(join(s.pc, 'shrink'), Buffer.alloc(10))]
  // 3100 + 10 + 커지는 100
  space = 3209
  const look = await s.look(paths)
  const refused = await s.transfers.start(s.id, look.ticket, overwriteAll(look))
  assert.ok(!refused.ok && refused.code === 'no-space')
  space = 3210
  ok(await s.transfers.start(s.id, look.ticket, overwriteAll(look)))
  assert.deepEqual((await s.settled()).map((line) => line.state), ['done', 'done'])
})

test('폴더를 나란히 읽고 만들어도 같은 이름의 번호와 차례, 결과가 하나씩 할 때와 같다', { skip }, async (t) => {
  const answers: unknown[] = []
  for (const parallel of [1, 8]) {
    const s = await ready(t, { scanLimits: { parallel } })
    const top = join(s.pc, 'top')
    for (let n = 0; n < 30; n++) {
      mkdirSync(join(top, `d${n}`, 'in', 'deep'), { recursive: true })
      s.write(join(top, `d${n}`, 'in', 'f'), `${n}`)
      // 반은 서버에 이미 있다
      if (n % 2) {
        mkdirSync(join(s.srv, 'top', `d${n}`, 'in'), { recursive: true })
        s.write(join(s.srv, 'top', `d${n}`, 'in', 'f'), 'old')
      }
    }
    const look = await s.look([top])
    answers.push(look.same.map(({ key, path, within }) => [key, path, within]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? 'merge' : 'overwrite' }))))
    assert.deepEqual(states(await s.settled()), [['top', 'done', undefined]])
    answers.push(s.there(), read(join(s.srv, 'top', 'd29', 'in', 'f')))
    // 내려받기의 훑기도 같다
    const down = ok(await s.transfers.look(s.id, [join(s.srv, 'top')]))
    answers.push([down.files, down.bytes])
  }
  assert.deepEqual(answers.slice(0, 4), answers.slice(4))
})

test('폴더를 만들지 못하면 거기서 멈춘다', { skip }, async (t) => {
  const s = await ready(t)
  const top = join(s.pc, 'top')
  for (let n = 0; n < 20; n++) mkdirSync(join(top, `d${n}`, 'deep'), { recursive: true })
  s.write(join(top, 'd0', 'deep', 'f'), 'x')
  const look = await s.look([top])
  // 훑은 뒤에 같은 이름의 파일이 생겼다
  s.write(join(s.srv, 'top'), 'file')
  ok(await s.transfers.start(s.id, look.ticket, []))
  assert.deepEqual(states(await s.settled()), [['top', 'stopped', '그사이 같은 이름이 생겨서 올리지 않았어요']])
  assert.deepEqual(s.there(), ['top'])
})

test('덮어쓸 것을 올리다 취소하면 임시 파일과 폴더를 치운다. 끊겨서 못 치운 것은 다음 전송 연결에서', { skip }, async (t) => {
  const s = await ready(t, {}, { slow: { rate: 1_000_000 } })
  const big = s.write(join(s.pc, 'big'), Buffer.alloc(5_000_000, 1))
  s.write(join(s.srv, 'big'), 'old')
  const begin = async (): Promise<number> => {
    const look = await s.look([big])
    const [id] = ok(await s.transfers.start(s.id, look.ticket, overwriteAll(look)))
    await until(() => (s.transfers.list().at(-1)?.bytesDone ?? 0) > 0, '올리기 시작')
    return id!
  }
  const id = await begin()
  s.transfers.cancel(id)
  await until(() => temps(s.there()).length === 0, '임시 파일과 폴더가 지워짐')
  assert.deepEqual(s.there(), ['big'])

  await begin()
  s.proxy!.cut()
  const [, paused] = await s.settled()
  assert.equal(temps(s.there()).length, 2)
  // 멈춰 둔 것을 그만두면 다음 전송 연결에서 치운다
  s.transfers.cancel(paused!.id)
  await s.up([s.write(join(s.pc, 'small'), 'x')])
  await until(() => temps(s.there()).length === 0, '남긴 것이 지워짐')
  assert.deepEqual([s.there(), read(join(s.srv, 'big'))], [['big', 'small'], 'old'])
})

test('덮어쓰기를 고른 뒤 서버의 파일이 바뀌면 덮지 않는다: 창이 떠 있는 동안, 올리는 중, 덮어쓰기 명령 바로 앞. 나머지는 계속', { skip }, async (t) => {
  const s = await ready(t, {}, { bin: true, slow: { rate: 1_000_000 } })
  const cat = fakeCat(s.server.box)
  mkdirSync(join(s.pc, 'd'))
  mkdirSync(join(s.srv, 'd'))
  for (const name of ['asked', 'sending', 'other']) {
    s.write(join(s.srv, 'd', name), 'old\n')
    s.write(join(s.pc, 'd', name), name === 'sending' ? Buffer.alloc(3_000_000, 1) : `new ${name}`)
  }
  // 합치는 폴더 안의 것도 같다
  const look = await s.look([join(s.pc, 'd')])
  appendFileSync(join(s.srv, 'd', 'asked'), 'one more\n')
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? 'merge' : 'overwrite' }))))
  await until(() => s.there().some((name) => /\/infradesk-[0-9a-f]{24}$/.test(name) && statSync(join(s.srv, name)).size > 100_000), '큰 것을 올리는 중')
  appendFileSync(join(s.srv, 'd', 'sending'), 'one more\n')
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.ask, line!.filesDone], ['asking', { kind: 'target', count: 2, places: ['asked', 'sending'] }, 1])
  assert.deepEqual(['asked', 'sending', 'other'].map((name) => read(join(s.srv, 'd', name))), ['old\none more\n', 'old\none more\n', 'new other'])
  // [그래도 덮어쓰기]. 올려 둔 것은 다시 올리지 않는다
  const sent = s.proxy!.moved.up
  s.transfers.resume(line!.id, 'target')
  const [answered] = await s.settled()
  assert.deepEqual([answered!.state, answered!.filesDone], ['done', 3])
  assert.equal(read(join(s.srv, 'd', 'asked')), 'new asked')
  assert.equal(statSync(join(s.srv, 'd', 'sending')).size, 3_000_000)
  assert.deepEqual(temps(s.there()), [])
  assert.ok(s.proxy!.moved.up - sent < 1_000_000, `다시 올린 양 ${s.proxy!.moved.up - sent}`)

  // 앞의 덮어쓰기 명령이 도는 동안 다 올라와 기다리는 것
  s.write(join(s.srv, 'slow'), 'old')
  s.write(join(s.srv, 'queued'), 'old')
  const first = await s.look([s.write(join(s.pc, 'slow'), 'WAIT new')])
  ok(await s.transfers.start(s.id, first.ticket, overwriteAll(first)))
  await until(() => s.transfers.list().at(-1)!.finishing === true, '덮어쓰기에 들어감')
  const second = await s.look([s.write(join(s.pc, 'queued'), 'new')])
  ok(await s.transfers.start(s.id, second.ticket, overwriteAll(second)))
  await until(() => temps(s.there()).some((name) => /\/infradesk-/.test(name) && statSync(join(s.srv, name), { throwIfNoEntry: false })?.size === 3), '둘째가 다 올라옴')
  appendFileSync(join(s.srv, 'queued'), '!')
  cat.go()
  const lines = await s.settled()
  assert.deepEqual(states(lines.slice(-2)), [['slow', 'done', undefined], ['queued', 'asking', undefined]])
  s.transfers.cancel(lines.at(-1)!.id)
  await until(() => temps(s.there()).length === 0, '임시 파일이 지워짐')
  assert.equal(read(join(s.srv, 'queued')), 'old!')
})

test("'완료'를 알리는 그 자리에서 서버에 덮어쓰기의 임시 폴더가 없다", { skip }, async (t) => {
  let srv = ''
  /** '완료'가 처음 온 때 서버에 있던 임시 것. 시간에 기대지 않는다 */
  const seen: Record<string, string[]> = {}
  // 폴더를 치우는 왕복이 알림보다 오래 걸리게
  const s = await ready(t, {
    notifyMs: 0,
    changed: (all) => {
      for (const line of all) if (line.state === 'done') seen[line.id] ??= temps(namesUnder(srv).sort())
    }
  }, { slow: { delayMs: 30 } })
  srv = s.srv
  // 덮어쓰기만 여럿 / 덮어쓰기와 늦게 끝나는 새 파일 / 덮어쓰기에 못 간 것(사라진 파일)이 마지막
  for (const [name, fresh, gone] of [['many', 0, false], ['late', 6_000_000, false], ['gone', 0, true]] as const) {
    const top = join(s.pc, name)
    mkdirSync(top)
    mkdirSync(join(s.srv, name))
    for (let n = 0; n < 14; n++) {
      s.write(join(top, `f${n}`), `new ${n}`)
      s.write(join(s.srv, name, `f${n}`), 'old')
    }
    if (fresh) s.write(join(top, 'zz'), Buffer.alloc(fresh, 1))
    if (gone) {
      s.write(join(top, 'zz'), Buffer.alloc(3_000_000, 1))
      s.write(join(s.srv, name, 'zz'), 'old')
    }
    const look = await s.look([top])
    if (gone) unlinkSync(join(top, 'zz'))
    const [id] = ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? 'merge' : 'overwrite' }))))
    const line = (await s.settled()).find((one) => one.id === id)!
    assert.equal(line.state, gone ? 'stopped' : 'done', `${name} ${line.message}`)
    assert.deepEqual(temps(s.there()), [], name)
    if (gone) continue
    await until(() => seen[id!] !== undefined, `'완료'를 알림 ${name}`)
    assert.deepEqual(seen[id!], [], name)
  }
})

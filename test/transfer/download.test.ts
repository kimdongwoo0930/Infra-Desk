// 진짜 sshd에서 받기: 내용, 같은 이름의 답, 링크와 특수 파일. 받는 폴더는 임시 폴더
import { platform } from '../../src/main/system/platform'
import { computerName } from '../../src/shared/config/os'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { code, ok } from '../helpers/files'
import { tempDir } from '../helpers/temp'
import { until } from '../helpers/pool'
import { STATUS } from '../helpers/files'
import { boxed, hostile } from './setup'

const PC = computerName(platform().os)

const skip = skipBoxed

test('큰 파일, 빈 파일, 작은 파일 여럿, 깊은 폴더를 받는다. 수정한 때와 실행 권한은 서버 것', { skip }, async (t) => {
  const s = await boxed(t)
  const big = randomBytes(5_000_003)
  writeFileSync(s.at('big.sh'), big)
  chmodSync(s.at('big.sh'), 0o755)
  utimesSync(s.at('big.sh'), 1_600_000_000, 1_600_000_000)
  writeFileSync(s.at('empty'), '')
  mkdirSync(s.at('many'))
  for (let n = 0; n < 120; n++) writeFileSync(s.at('many', `f${n}`), `${n}\n`)
  const deep = Array.from({ length: 20 }, (_, n) => `d${n}`)
  mkdirSync(s.at('tree', ...deep), { recursive: true })
  writeFileSync(s.at('tree', ...deep, 'leaf'), 'leaf')
  mkdirSync(s.at('tree', 'hollow'))

  const paths = ['big.sh', 'empty', 'many', 'tree'].map((name) => s.at(name))
  const look = ok(await s.transfers.look(s.id, paths))
  assert.deepEqual([look.files, look.same], [123, []])
  ok(await s.transfers.start(s.id, look.ticket, []))
  assert.equal(code(await s.transfers.start(s.id, look.ticket, [])), 'stale')
  const lines = await s.settled()

  assert.deepEqual(lines.map((l) => [l.name, l.state, l.isFolder, l.filesDone, l.files]), [['big.sh', 'done', false, 1, 1], ['empty', 'done', false, 1, 1], ['many', 'done', true, 120, 120], ['tree', 'done', true, 1, 1]])
  assert.ok(lines.every((l) => l.bytes === l.bytesDone))
  assert.ok(readFileSync(s.local('big.sh')).equals(big))
  assert.equal(statSync(s.local('big.sh')).mtimeMs, 1_600_000_000_000)
  assert.equal(statSync(s.local('big.sh')).mode & 0o100, platform().hasFileModes ? 0o100 : 0)
  assert.equal(readFileSync(s.local('empty')).length, 0)
  assert.equal(readFileSync(s.local('many', 'f77'), 'utf8'), '77\n')
  assert.equal(readFileSync(s.local('tree', ...deep, 'leaf'), 'utf8'), 'leaf')
  assert.ok(statSync(s.local('tree', 'hollow')).isDirectory())
  assert.deepEqual(s.files().filter((name) => name.includes('.part')), [])
  assert.deepEqual([s.awake.held, s.awake.times > 0], [0, true])

  // 이 PC의 경로는 화면에 가지 않는다
  assert.ok(!JSON.stringify([look, s.told, lines]).includes(s.into))

  ok(await s.transfers.reveal(lines[0]!.id))
  assert.deepEqual(s.shown, [s.local('big.sh')])
  s.transfers.clearDone(s.id)
  assert.deepEqual(s.transfers.list(), [])
})

test('폴더 안의 링크와 특수 파일은 건너뛰고 센다. 직접 고른 링크는 따라간다', { skip }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('folder'))
  writeFileSync(s.at('folder', 'real'), 'r')
  writeFileSync(s.at('target'), 'followed')
  symlinkSync(s.at('target'), s.at('folder', 'link'))
  symlinkSync(s.source, s.at('folder', 'loop'))
  execFileSync('mkfifo', [s.at('folder', 'pipe'), s.at('lonely')])
  symlinkSync(s.at('target'), s.at('chosen'))
  symlinkSync(s.at('nowhere'), s.at('broken'))

  const look = ok(await s.transfers.look(s.id, ['folder', 'chosen', 'broken', 'lonely'].map((n) => s.at(n))))
  assert.deepEqual(look.skipped, { links: 3, special: 2, badName: 0, denied: 0 })
  ok(await s.transfers.start(s.id, look.ticket, []))
  await s.settled()
  assert.deepEqual(s.files(), ['chosen', 'folder', 'folder/real'])
  assert.equal(readFileSync(s.local('chosen'), 'utf8'), 'followed')
})

test('같은 이름: 덮어쓰기, 건너뛰기, 새 이름, 합치기. 받는 쪽에만 있는 것은 그대로', { skip }, async (t) => {
  const s = await boxed(t)
  for (const name of ['over', 'skip', 'ren', 'mixed']) writeFileSync(s.at(name), `server ${name}`)
  mkdirSync(s.at('dir', 'sub'), { recursive: true })
  for (const name of ['dir/new', 'dir/same', 'dir/sub/deep', 'dir/sub/fresh']) writeFileSync(s.at(name), `server ${name}`)
  for (const name of ['over', 'skip', 'ren']) writeFileSync(s.local(name), `mine ${name}`)
  mkdirSync(s.local('mixed'))
  mkdirSync(s.local('dir', 'sub'), { recursive: true })
  for (const name of ['dir/same', 'dir/sub/deep', 'dir/only-mine']) writeFileSync(s.local(name), `mine ${name}`)

  const paths = ['over', 'skip', 'ren', 'mixed', 'dir'].map((n) => s.at(n))
  const look = ok(await s.transfers.look(s.id, paths))
  const byPath = new Map(look.same.map((same) => [same.path, same]))
  assert.deepEqual([...byPath.keys()].sort(), ['dir', 'dir/same', 'dir/sub/deep', 'mixed', 'over', 'ren', 'skip'])
  assert.deepEqual([byPath.get('dir')!.canMerge, byPath.get('dir')!.canOverwrite], [true, false])
  assert.deepEqual([byPath.get('mixed')!.canMerge, byPath.get('mixed')!.canOverwrite], [false, false])
  assert.equal(byPath.get('dir/sub/deep')!.within, byPath.get('dir')!.key)
  assert.equal(byPath.get('ren')!.suggested, 'ren (1)')
  const key = (path: string): number => byPath.get(path)!.key

  assert.equal(code(await s.transfers.start(s.id, look.ticket, [])), 'need-answer')
  const answers = [
    { key: key('over'), do: 'overwrite' as const },
    { key: key('skip'), do: 'skip' as const },
    { key: key('ren'), do: 'rename' as const, name: 'renamed' },
    { key: key('mixed'), do: 'rename' as const, name: 'mixed-file' },
    { key: key('dir'), do: 'merge' as const },
    { key: key('dir/same'), do: 'overwrite' as const },
    { key: key('dir/sub/deep'), do: 'skip' as const }
  ]
  for (const name of ['../out', 'a/b', '..', ' ']) {
    assert.equal(code(await s.transfers.start(s.id, look.ticket, [...answers.filter((a) => a.key !== key('ren')), { key: key('ren'), do: 'rename', name }])), 'invalid-name', name)
  }
  assert.equal(code(await s.transfers.start(s.id, look.ticket, [...answers, { key: key('mixed'), do: 'merge' }])), 'invalid-request')
  ok(await s.transfers.start(s.id, look.ticket, answers))
  const lines = await s.settled()

  assert.deepEqual(lines.map((l) => [l.name, l.state]), [['over', 'done'], ['renamed', 'done'], ['mixed-file', 'done'], ['dir', 'done']])
  const read = (name: string): string => readFileSync(s.local(name), 'utf8')
  assert.deepEqual(['over', 'skip', 'ren', 'renamed'].map(read), ['server over', 'mine skip', 'mine ren', 'server ren'])
  assert.deepEqual(['dir/new', 'dir/same', 'dir/sub/deep', 'dir/sub/fresh', 'dir/only-mine'].map(read), ['server dir/new', 'server dir/same', 'mine dir/sub/deep', 'server dir/sub/fresh', 'mine dir/only-mine'])
  assert.deepEqual(s.files().filter((name) => name.includes('.part')), [])
})

test('폴더 이름을 바꾸면 안의 것은 새 폴더로 간다', { skip }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('dir'))
  writeFileSync(s.at('dir', 'a'), 'server')
  mkdirSync(s.local('dir'))
  writeFileSync(s.local('dir', 'a'), 'mine')
  const look = ok(await s.transfers.look(s.id, [s.at('dir')]))
  ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'rename', name: 'other' }]))
  await s.settled()
  assert.deepEqual([readFileSync(s.local('other', 'a'), 'utf8'), readFileSync(s.local('dir', 'a'), 'utf8')], ['server', 'mine'])
})

test('살펴본 뒤에 생긴 이름은 덮지 않는다. 새 이름이었으면 다음 번호', { skip }, async (t) => {
  const s = await boxed(t)
  writeFileSync(s.at('late'), 'server')
  writeFileSync(s.at('ren'), 'server')
  writeFileSync(s.local('ren'), 'mine')
  const look = ok(await s.transfers.look(s.id, [s.at('late'), s.at('ren')]))
  writeFileSync(s.local('late'), 'appeared')
  writeFileSync(s.local('wanted'), 'appeared')
  ok(await s.transfers.start(s.id, look.ticket, [{ key: look.same[0]!.key, do: 'rename', name: 'wanted' }]))
  const lines = await s.settled()
  assert.deepEqual(lines.map((l) => [l.name, l.state, l.message]), [['late', 'stopped', '그사이 같은 이름이 생겨서 받지 않았어요'], ['wanted (1)', 'done', undefined]])
  assert.deepEqual(['late', 'wanted', 'wanted (1)'].map((n) => readFileSync(s.local(n), 'utf8')), ['appeared', 'appeared', 'server'])
  assert.deepEqual(s.files(), ['late', 'ren', 'wanted', 'wanted (1)'])
})

test('받는 폴더 안의 링크를 따라 바깥에 쓰지 않는다: 바꿔치기한 하위 폴더, 덮어쓸 자리의 링크', { skip }, async (t) => {
  const s = await boxed(t)
  const outside = tempDir()
  writeFileSync(join(outside, 'victim'), 'keep')
  mkdirSync(s.at('dir', 'sub'), { recursive: true })
  writeFileSync(s.at('dir', 'sub', 'file'), 'server')
  writeFileSync(s.at('over'), 'server')
  mkdirSync(s.local('dir', 'sub'), { recursive: true })
  writeFileSync(s.local('over'), 'mine')

  const look = ok(await s.transfers.look(s.id, [s.at('dir'), s.at('over')]))
  renameSync(s.local('dir', 'sub'), s.local('dir', 'moved'))
  symlinkSync(outside, s.local('dir', 'sub'))
  renameSync(s.local('over'), s.local('kept'))
  symlinkSync(join(outside, 'victim'), s.local('over'))
  const [dir, over] = look.same
  ok(await s.transfers.start(s.id, look.ticket, [{ key: dir!.key, do: 'merge' }, { key: over!.key, do: 'overwrite' }]))
  const lines = await s.settled()

  assert.deepEqual(lines.map((l) => [l.state, l.message]), [
    ['stopped', '받는 폴더 밖을 가리키는 링크가 있어서 받지 않았어요'],
    ['stopped', '링크나 폴더라서 덮어쓰지 않았어요']
  ])
  assert.equal(readFileSync(join(outside, 'victim'), 'utf8'), 'keep')
  assert.equal(existsSync(join(outside, 'file')), false)
  assert.ok(lstatSync(s.local('over')).isSymbolicLink())
  assert.deepEqual(s.files().filter((name) => name.includes('.part')), [])
})

test('받는 폴더가 없거나 쓸 수 없으면, 공간이 모자라면 시작하지 않는다', { skip: skip || process.getuid?.() === 0 }, async (t) => {
  let room = 10
  const s = await boxed(t, { free: async () => room })
  writeFileSync(s.at('a'), randomBytes(3_000_000))
  const look = ok(await s.transfers.look(s.id, [s.at('a')]))
  const refused = await s.transfers.start(s.id, look.ticket, [])
  assert.deepEqual([code(refused), !refused.ok && refused.message], ['no-space', `이 ${PC}의 공간이 3MB 모자라요`])
  room = 1e12
  ok(await s.transfers.start(s.id, look.ticket, []))
  await s.settled()

  // 임시 폴더를 지우기 전에 되돌린다
  chmodSync(s.into, 0o500)
  const denied = await s.transfers.look(s.id, [s.at('a')]).finally(() => chmodSync(s.into, 0o700))
  assert.equal(code(denied), 'folder-denied')
  await s.data.settings.update({ files: { downloadDir: join(s.into, 'none') } })
  assert.equal(code(await s.transfers.look(s.id, [s.at('a')])), 'folder-missing')
})

test('같은 이름 창의 크기와 때, 적은 이름의 검사', { skip }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('dir'))
  mkdirSync(s.local('dir'))
  writeFileSync(s.at('a'), 'server')
  writeFileSync(s.at('dir', 'b'), 'server')
  writeFileSync(s.local('a'), 'mine!!!!')
  writeFileSync(s.local('dir', 'b'), 'me')
  writeFileSync(s.local('dir', 'taken'), '')
  const look = ok(await s.transfers.look(s.id, [s.at('a'), s.at('dir')]))
  const byPath = new Map(look.same.map((same) => [same.path, same]))
  const a = byPath.get('a')!
  assert.deepEqual([a.there.size, a.coming.size], [8, 6])
  assert.ok(a.there.modifiedAt > 0 && a.coming.modifiedAt > 0)
  const nested = byPath.get('dir/b')!
  assert.equal(await s.transfers.checkName(s.id, look.ticket, a.key, 'fresh'), null)
  // 합칠 하위 폴더 안의 것은 그 폴더에서 본다
  assert.equal(await s.transfers.checkName(s.id, look.ticket, nested.key, 'a'), null)
  for (const name of ['taken', 'TAKEN']) assert.equal(await s.transfers.checkName(s.id, look.ticket, nested.key, name), '이미 있는 이름이에요')
  assert.ok(await s.transfers.checkName(s.id, look.ticket, a.key, '../x'))
  assert.ok(await s.transfers.checkName(s.id, look.ticket, a.key, ''))
  assert.equal(await s.transfers.checkName(s.id, look.ticket + 1, a.key, 'fresh'), '다시 골라 주세요')
})

test('폴더의 줄은 그 안에서 건너뛴 수를 갖고, 한 줄씩 지운다', { skip }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('dir'))
  writeFileSync(s.at('dir', 'a'), 'a')
  symlinkSync('a', s.at('dir', 'link'))
  writeFileSync(s.at('one'), '1')
  const done = await s.get([s.at('dir'), s.at('one')])
  assert.deepEqual(done.map((line) => line.skipped?.links), [1, undefined])
  assert.equal(s.transfers.running(), 0)
  s.transfers.remove(done[0]!.id)
  assert.deepEqual(s.transfers.list().map((line) => line.name), ['one'])
})

test('권한: 주인만 읽는 것은 받아서도 그렇고, 덮어쓰면 있던 파일보다 남에게 더 열지 않는다', { skip: skip || process.platform === 'win32' }, async (t) => {
  const s = await boxed(t)
  const mode = (path: string): number => statSync(path).mode & 0o777
  const make = (path: string, bits: number): void => {
    writeFileSync(path, 'x')
    chmodSync(path, bits)
  }
  for (const [name, bits] of [['secret', 0o600], ['script', 0o700], ['shared', 0o640], ['open', 0o755], ['kept', 0o644], ['tool', 0o600]] as const) make(s.at(name), bits)
  mkdirSync(s.at('folder'))
  make(s.at('folder', 'key'), 0o400)
  make(s.local('kept'), 0o660)
  make(s.local('tool'), 0o750)
  /** 이 PC에서 새 파일이 보통 갖는 권한 */
  writeFileSync(s.local('usual'), '')
  const usual = mode(s.local('usual'))
  const allowed = usual | ((usual & 0o444) >> 2)

  const names = ['secret', 'script', 'shared', 'open', 'kept', 'tool', 'folder']
  const paths = names.map((name) => s.at(name))
  const look = ok(await s.transfers.look(s.id, paths))
  assert.deepEqual(look.same.map((same) => same.name).sort(), ['kept', 'tool'])
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  const lines = await s.settled()
  assert.ok(lines.every((line) => line.state === 'done'))
  assert.deepEqual(
    ['secret', 'script', 'folder/key', 'shared', 'open', 'kept', 'tool'].map((name) => mode(s.local(name))),
    [0o600, 0o700 & allowed, 0o400, 0o640 & allowed, 0o755 & allowed, 0o640, 0o600]
  )
})

test('덮어쓰기를 고른 뒤 이 PC의 파일이 바뀌면 덮지 않는다: 창이 떠 있는 동안, 받는 중. 나머지는 계속', async (t) => {
  // 큰 것의 뒷부분은 go()까지 붙잡는다
  const big = Buffer.alloc(100_000, 1)
  let go = false
  const s = await hostile(t, {
    files: { '/srv/d/': {}, '/srv/d/asked': { data: Buffer.from('new asked') }, '/srv/d/getting': { data: big }, '/srv/d/other': { data: Buffer.from('new other') } },
    read: (sftp, id, offset, length) => {
      if (go || offset === 0) return false
      const timer = setInterval(() => go && (clearInterval(timer), offset >= big.length ? sftp.status(id, STATUS.EOF) : sftp.data(id, big.subarray(offset, offset + length))), 10)
      t.after(() => clearInterval(timer))
      return true
    }
  })
  mkdirSync(join(s.into, 'd'))
  for (const name of ['asked', 'getting', 'other']) writeFileSync(join(s.into, 'd', name), 'old\n')
  const look = ok(await s.transfers.look(s.id, ['/srv/d']))
  appendFileSync(join(s.into, 'd', 'asked'), 'mine\n')
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? 'merge' : 'overwrite' }))))
  await until(() => s.files().some((name) => name.endsWith('.part')) && s.transfers.list()[0]!.bytesDone > 10_000, '큰 것을 받는 중')
  appendFileSync(join(s.into, 'd', 'getting'), 'mine\n')
  go = true
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.ask, line!.filesDone], ['asking', { kind: 'target', count: 2, places: ['asked', 'getting'] }, 1])
  assert.deepEqual(['asked', 'getting', 'other'].map((name) => readFileSync(join(s.into, 'd', name), 'utf8')), ['old\nmine\n', 'old\nmine\n', 'new other'])
  s.transfers.resume(line!.id, 'target')
  const [answered] = await s.settled()
  assert.deepEqual([answered!.state, answered!.filesDone], ['done', 3])
  assert.equal(readFileSync(join(s.into, 'd', 'asked'), 'utf8'), 'new asked')
  assert.equal(statSync(join(s.into, 'd', 'getting')).size, big.length)
  assert.deepEqual(s.files().filter((name) => name.includes('.part')), [])
})

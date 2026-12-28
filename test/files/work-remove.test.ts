// 파일 작업: 삭제. 임시 폴더(상자) 밖에 쓰지 못하는 sshd에서만 돈다(boxed-sshd.ts)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { code, ok } from '../helpers/files'
import { practice } from '../helpers/work'

const skip = skipBoxed
const mac = process.platform === 'darwin'

test('이상한 이름도 그것만 지운다. 링크는 링크만 지운다', { skip }, async (t) => {
  const s = await practice(t)
  const names = ['line\nbreak', 'end\n', `q'u"o`, '$(touch pwned)', '-rf', '--', ' sp ', '*', '한'.normalize('NFD')]
  for (const name of names) {
    mkdirSync(s.at(name))
    writeFileSync(join(s.at(name), 'inner'), '')
  }
  mkdirSync(s.at('keep'))
  s.write('keep/precious', 'p')
  mkdirSync(s.at('doomed'))
  symlinkSync(s.at('keep'), s.at('doomed', 'link'))
  symlinkSync(s.at('keep'), s.at('direct'))
  const paths = [...names.map((name) => s.at(name)), s.at('doomed'), s.at('direct')]
  const result = ok(await s.remove(...paths))
  assert.deepEqual([result.removed, result.failed], [paths, []])
  assert.deepEqual(readdirSync(s.dir), ['keep'])
  assert.equal(readFileSync(s.at('keep', 'precious'), 'utf8'), 'p')
  assert.ok(!existsSync(join(s.box, 'pwned')))
})

test('삭제: 번호는 한 번만. 그사이 종류가 바뀌면 지우지 않고, 바깥 것만 고른다', { skip }, async (t) => {
  const s = await practice(t)
  s.write('x')
  const look = ok(await s.work.removeLook(s.id, [s.at('x')]))
  assert.equal(code(await s.work.remove(s.id, look.ticket + 1)), 'stale')
  execFileSync('rm', [s.at('x')])
  mkdirSync(s.at('x'))
  s.write('x/y')
  const changed = ok(await s.work.remove(s.id, look.ticket))
  assert.deepEqual([changed.removed, changed.failed.length, existsSync(s.at('x', 'y'))], [[], 1, true])
  assert.equal(code(await s.work.remove(s.id, look.ticket)), 'stale')
  const both = ok(await s.work.removeLook(s.id, [s.at('x', 'y'), s.at('x')]))
  assert.deepEqual(both.items, [{ path: s.at('x'), kind: 'dir' }])
  s.work.removeDrop(s.id)
  assert.equal(code(await s.work.remove(s.id, both.ticket)), 'stale')
})

test('지우지 않는 곳: /, 바로 아래, 로그인 폴더와 그 위', { skip }, async (t) => {
  const s = await practice(t)
  // SFTP의 로그인 폴더도 상자다. 맥에서만 그렇게 감싼다
  // / 바로 아래의 것은 그 OS에 있는 폴더로
  for (const path of ['/', '/etc', '/usr', '/tmp', ...(mac ? ['/Users', '/private', s.box, dirname(s.box)] : ['/var', '/home'])]) {
    assert.equal(code(await s.work.removeLook(s.id, [path])), 'protected', path)
  }
  symlinkSync(dirname(s.box), s.at('up'))
  if (mac) assert.equal(code(await s.work.removeLook(s.id, [join(s.at('up'), s.box.split('/').at(-1)!)])), 'protected')
  // 막힌 곳에서는 폴더를 훑는 글을 아예 보내지 않는다
  assert.ok(!s.logged.some((entry) => entry.label === '삭제 권한 보기'))
  assert.ok(existsSync(s.dir))
})

test('root 로그인은 rm -rf 대신 한 칸씩 지운다', { skip: skip || !mac }, async (t) => {
  const s = await practice(t, { bin: true })
  mkdirSync(join(s.box, 'bin'))
  writeFileSync(join(s.box, 'bin', 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 })
  writeFileSync(join(s.box, 'bin', 'rm'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${join(s.box, 'rm-calls')}'\nexec /bin/rm "$@"\n`, { mode: 0o755 })
  mkdirSync(s.at('tree', 'sub'), { recursive: true })
  s.write('tree/sub/a')
  assert.deepEqual(ok(await s.remove(s.at('tree'))).failed, [])
  assert.ok(!existsSync(s.at('tree')))
  assert.ok(!readFileSync(join(s.box, 'rm-calls'), 'utf8').includes('-rf'))
})

test('안에 디스크가 연결된 폴더는 지우지 않는다. 연결된 곳 자체도', { skip: skip || !mac }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('outer', 'deep', 'mnt'), { recursive: true })
  s.write('outer/first', 'f')
  const image = join(s.box, 'disk.dmg')
  const mount = s.at('outer', 'deep', 'mnt')
  execFileSync('hdiutil', ['create', '-size', '2m', '-fs', 'HFS+', '-volname', 'idrtest', image], { stdio: 'ignore' })
  execFileSync('hdiutil', ['attach', image, '-mountpoint', mount, '-nobrowse'], { stdio: 'ignore' })
  try {
    writeFileSync(join(mount, 'on-disk'), 'd')
    // 세기 전에 거절한다
    for (const path of [s.at('outer'), mount]) {
      const result = await s.work.removeLook(s.id, [path])
      assert.ok(!result.ok && /연결/.test(result.message), JSON.stringify(result))
    }
    assert.deepEqual([readFileSync(join(mount, 'on-disk'), 'utf8'), existsSync(s.at('outer', 'first'))], ['d', true])
  } finally {
    // 여기서 떼야 실패해도 연결된 채로 남지 않는다
    execFileSync('hdiutil', ['detach', mount, '-force'], { stdio: 'ignore' })
  }
})

test('삭제: 창이 뜬 사이 같은 이름의 다른 것이 되면 지우지 않는다. 이미 없으면 지운 것으로 친다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('swap'))
  s.write('swap/old')
  mkdirSync(s.at('grown'))
  s.write('grown/a')
  s.write('file', 'aaaa')
  s.write('gone')
  mkdirSync(s.at('kept'))
  s.write('kept/a')
  const paths = ['swap', 'grown', 'file', 'gone', 'kept'].map((name) => s.at(name))
  const look = ok(await s.work.removeLook(s.id, paths))
  const count = ok(await s.work.removeCount(s.id, look.ticket))
  assert.deepEqual(count.each!.map((one) => one.files), [1, 1, 1, 1, 1])
  execFileSync('mv', [s.at('swap'), s.at('moved')])
  mkdirSync(s.at('swap'))
  s.write('swap/important')
  // 고친 때의 초가 달라지게
  await new Promise((resolve) => setTimeout(resolve, 1100))
  s.write('grown/new')
  execFileSync('mv', [s.at('file'), s.at('file.old')])
  execFileSync('cp', ['-p', s.at('file.old'), s.at('file')])
  execFileSync('rm', [s.at('gone')])
  const result = ok(await s.work.remove(s.id, look.ticket))
  assert.deepEqual(result.removed, [s.at('gone'), s.at('kept')])
  assert.deepEqual(result.failed.map((one) => [one.path, one.message]), paths.slice(0, 3).map((path) => [path, '그사이 바뀌었어요. 다시 골라 주세요']))
  assert.deepEqual(['swap/important', 'grown/new', 'file'].map((name) => existsSync(s.at(name))), [true, true, true])
})

test('권한 없는 것이 섞이면 일부만 지웠다고 말한다', { skip: skip || process.getuid?.() === 0 }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('mixed', 'shut'), { recursive: true })
  s.write('mixed/shut/held')
  s.write('mixed/free')
  chmodSync(s.at('mixed', 'shut'), 0o500)
  s.write('other')
  const result = ok(await s.remove(s.at('mixed'), s.at('other')))
  chmodSync(s.at('mixed', 'shut'), 0o700)
  assert.deepEqual(result.removed, [s.at('other')])
  assert.deepEqual(result.failed, [{ path: s.at('mixed'), message: '권한이 없어서 일부만 지웠어요' }])
  assert.deepEqual([existsSync(s.at('mixed', 'free')), existsSync(s.at('mixed', 'shut', 'held'))], [false, true])
})

test('지우기 전에 파일 수와 용량을 센다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('many', 'sub'), { recursive: true })
  for (let i = 0; i < 5; i++) s.write(`many/f${i}\n`)
  s.write('many/sub/g', 'x'.repeat(100_000))
  s.write('one', '1234')
  const look = ok(await s.work.removeLook(s.id, [s.at('many'), s.at('one')]))
  const count = ok(await s.work.removeCount(s.id, look.ticket))
  assert.equal(count.files, 7)
  assert.ok(count.bytes >= 100_000 && !count.over && !count.unknown, JSON.stringify(count))
})

test('명령을 막은 계정은 빈 폴더와 파일만 지운다', { skip: skip || !mac }, async (t) => {
  const s = await practice(t, { restricted: true })
  mkdirSync(s.at('empty'))
  mkdirSync(s.at('full'))
  s.write('full/a')
  s.write('file')
  const result = ok(await s.remove(s.at('empty'), s.at('file'), s.at('full')))
  assert.deepEqual([result.removed, result.failed.map((one) => one.message)], [[s.at('empty'), s.at('file')], ['이 서버에서는 할 수 없어요']])
  assert.ok(existsSync(s.at('full', 'a')))
  assert.equal(code(await s.work.paste(s.id, s.at('full', 'a'), s.dir, 'new')), 'no-command')
})

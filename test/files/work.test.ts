// 새로 만들기, 이름 바꾸기, 삭제, 복사. 임시 폴더(상자) 밖에 쓰지 못하는 sshd에서만 돈다(boxed-sshd.ts)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { checkFileName, freeName, splitName } from '../../src/shared/rules/fileName'
import { boxedSshd, skipBoxed } from '../helpers/boxed-sshd'
import { code, filesAt, ok, type FilesOptions } from '../helpers/files'

const skip = skipBoxed
const mac = process.platform === 'darwin'

async function practice(t: TestContext, options: Parameters<typeof boxedSshd>[1] = {}, files: FilesOptions = {}) {
  const server = await boxedSshd(t, options)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts, ...files }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const id = made.saved.id
  const dir = join(server.box, 'work')
  mkdirSync(dir)
  const at = (...names: string[]): string => join(dir, ...names)
  const write = (name: string, content = name): string => (writeFileSync(at(name), content), at(name))
  const remove = async (...paths: string[]) => {
    const look = ok(await made.files.work.removeLook(id, paths))
    return made.files.work.remove(id, look.ticket)
  }
  return { ...made, id, box: server.box, dir, at, write, remove, work: made.files.work }
}

test('이름 규칙: 앞뒤 공백을 떼고 NFC로. 번호 붙이기는 확장자 앞에', () => {
  assert.deepEqual(checkFileName('  한.txt '.normalize('NFD')), { ok: true, name: '한.txt' })
  for (const name of ['', '  ', '.', '..', 'a/b', 'a\nb', 'a\0', 'a\uFFFD', '\uD800', '가'.repeat(86)]) assert.equal(checkFileName(name).ok, false, JSON.stringify(name))
  assert.deepEqual(['a.txt', 'a.tar.gz', '.env', 'a', '.a.b'].map(splitName), [['a', '.txt'], ['a', '.tar.gz'], ['.env', ''], ['a', ''], ['.a', '.b']])
  const taken = new Set(['a.tar.gz', 'a (1).tar.gz', '.env'])
  assert.deepEqual([freeName('a.tar.gz', taken), freeName('.env', taken), freeName('b', taken)], ['a (2).tar.gz', '.env (1)', 'b'])
})

test('새 파일과 폴더를 만든다. 같은 이름(NFC)과 쓸 수 없는 곳은 거절한다', { skip }, async (t) => {
  const s = await practice(t)
  assert.equal(ok(await s.work.create(s.id, s.dir, ' 새 파일.txt ', 'file')), s.at('새 파일.txt'))
  assert.equal(readFileSync(s.at('새 파일.txt'), 'utf8'), '')
  ok(await s.work.create(s.id, s.dir, "-rf $(id) '", 'dir'))
  assert.ok(statSync(s.at("-rf $(id) '")).isDirectory())
  writeFileSync(s.at('나'.normalize('NFD')), '')
  for (const [name, kind] of [['새 파일.txt', 'file'], ['새 파일.txt', 'dir'], ['나', 'file']] as const) assert.equal(code(await s.work.create(s.id, s.dir, name, kind)), 'exists', name)
  assert.equal(code(await s.work.create(s.id, s.dir, '../x', 'file')), 'invalid-name')
  mkdirSync(s.at('shut'), { mode: 0o500 })
  assert.equal(code(await s.work.create(s.id, s.at('shut'), 'x', 'file')), 'permission')
  chmodSync(s.at('shut'), 0o700)
})

test('이름을 바꾸면 열어 둔 것이 새 경로로 저장된다. 옛 경로에는 다시 생기지 않는다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('folder'))
  s.write('folder/conf', 'a\n')
  const file = ok(await s.files.read(s.id, s.at('folder', 'conf')))
  const moved = ok(await s.work.rename(s.id, s.at('folder'), 'renamed'))
  assert.equal(moved.to, s.at('renamed'))
  const again = ok(await s.work.rename(s.id, s.at('renamed', 'conf'), 'new.conf'))
  assert.equal(ok(await s.files.save(s.id, again.to, file.ticket, 'b\n')).kind, 'saved')
  assert.equal(readFileSync(s.at('renamed', 'new.conf'), 'utf8'), 'b\n')
  assert.deepEqual([existsSync(s.at('folder')), readdirSync(s.at('renamed'))], [false, ['new.conf']])
})

test('있는 이름으로는 바꾸지 않는다. 대소문자와 NFC/NFD만 바꾸는 것은 된다', { skip }, async (t) => {
  const s = await practice(t)
  s.write('a', 'A')
  s.write('b', 'B')
  mkdirSync(s.at('d'))
  assert.equal(code(await s.work.rename(s.id, s.at('a'), 'b')), 'exists')
  assert.equal(code(await s.work.rename(s.id, s.at('a'), 'd')), 'exists')
  assert.deepEqual([readFileSync(s.at('a'), 'utf8'), readFileSync(s.at('b'), 'utf8')], ['A', 'B'])
  ok(await s.work.rename(s.id, s.at('a'), 'A'))
  assert.ok(readdirSync(s.dir).includes('A'))
  const nfd = '한글'.normalize('NFD')
  s.write(nfd, 'H')
  ok(await s.work.rename(s.id, s.at(nfd), '한글'))
  assert.ok(readdirSync(s.dir).includes('한글'), JSON.stringify(readdirSync(s.dir)))
  assert.equal(code(await s.work.rename(s.id, s.at('none'), 'x')), 'not-found')
})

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

/** find와 du가 끝나지 않는 서버. 불린 것의 pid를 적는다 */
async function stuck(t: TestContext, options: Parameters<typeof practice>[2] = {}) {
  const s = await practice(t, { bin: true }, options)
  mkdirSync(join(s.box, 'bin'))
  const pids = join(s.box, 'pids')
  for (const name of ['find', 'du']) writeFileSync(join(s.box, 'bin', name), `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 60\n`, { mode: 0o755 })
  mkdirSync(s.at('deep'))
  s.write('deep/a')
  const started = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : [])
  const alive = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  const wait = async (done: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 500 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(done(), what)
  }
  return { ...s, started, begun: () => wait(() => started().length > 0, '시작하지 않았어요'), gone: () => wait(() => !started().some(alive), '서버에 남아 있어요') }
}

test('훑는 글은 시간을 넘기면 서버에서도 멈춘다', { skip }, async (t) => {
  const s = await stuck(t, { countMs: 1500 })
  ok(await s.work.removeLook(s.id, [s.at('deep')]))
  await s.begun()
  await s.gone()
})

test('훑는 글은 창을 닫거나 끊기면 서버에서도 멈춘다', { skip }, async (t) => {
  for (const stop of ['drop', 'cut'] as const) {
    const s = await stuck(t, { countMs: 3000 })
    const look = ok(await s.work.removeLook(s.id, [s.at('deep')]))
    await s.gone()
    const before = s.started().length
    const counting = s.work.removeCount(s.id, look.ticket)
    await s.begun()
    for (let i = 0; i < 300 && s.started().length === before; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(s.started().length > before)
    if (stop === 'drop') s.work.removeDrop(s.id)
    else s.files.closeAll()
    const began = Date.now()
    await s.gone()
    assert.ok(Date.now() - began < 2000, stop)
    await counting
  }
})

test('root 로그인은 훑기가 시간을 넘겨도, uid를 몰라도 지우지 않는 곳이 더 많다. 이름도 바꾸지 않는다', { skip: skip || !mac }, async (t) => {
  for (const id of ['echo 0', 'exit 1']) {
    const s = await stuck(t, { countMs: 1 })
    writeFileSync(join(s.box, 'bin', 'id'), `#!/bin/sh\n${id}\n`, { mode: 0o755 })
    // 세기 전에 거절하는 것만 시스템 폴더로 본다. 훑는 글은 가지 않는다
    for (const path of ['/usr/share', '/private/etc/ssh']) {
      const removed = await s.work.removeLook(s.id, [path])
      const renamed = await s.work.rename(s.id, path, 'idr-renamed')
      assert.deepEqual([code(removed), code(renamed), !renamed.ok && /앱에서는 이름을 바꾸지 않아요/.test(renamed.message)], ['protected', 'protected', true], `${id} ${path}`)
    }
    assert.deepEqual(s.started(), [])
  }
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

test('복사: 링크는 링크로, 권한과 시각은 그대로. 같은 곳에는 새 이름으로', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('src'))
  mkdirSync(s.at('dest'))
  s.write('src/secret', 's')
  chmodSync(s.at('src', 'secret'), 0o600)
  symlinkSync('secret', s.at('src', 'link'))
  const [look] = ok(await s.work.pasteLook(s.id, [s.at('src')], s.at('dest')))
  assert.deepEqual([look!.name, look!.from.kind, look!.to, look!.same], ['src', 'dir', undefined, false])
  assert.equal(ok(await s.work.paste(s.id, s.at('src'), s.at('dest'), 'new')), s.at('dest', 'src'))
  assert.equal(statSync(s.at('dest', 'src', 'secret')).mode & 0o777, 0o600)
  assert.equal(readlinkSync(s.at('dest', 'src', 'link')), 'secret')
  assert.equal(Math.floor(statSync(s.at('dest', 'src', 'secret')).mtimeMs / 1000), Math.floor(statSync(s.at('src', 'secret')).mtimeMs / 1000))
  assert.equal(code(await s.work.paste(s.id, s.at('src'), s.at('dest'), 'new')), 'exists')
  assert.equal(ok(await s.work.paste(s.id, s.at('src'), s.dir, 'rename')), s.at('src (1)'))
  assert.equal(ok(await s.work.paste(s.id, s.at('src', 'link'), s.dir, 'new')), s.at('link'))
  assert.ok(lstatSync(s.at('link')).isSymbolicLink())
  assert.ok(!readdirSync(s.dir).some((name) => name.startsWith('.infradesk')))
})

test('폴더를 자기 안에 붙이지 않는다. 링크를 거친 자기 안도', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('a', 'b'), { recursive: true })
  symlinkSync(s.at('a', 'b'), s.at('to-b'))
  for (const folder of [s.at('a'), s.at('a', 'b'), s.at('to-b')]) {
    assert.equal(code(await s.work.paste(s.id, s.at('a'), folder, 'rename')), 'same-file', folder)
    assert.equal(code(await s.work.pasteLook(s.id, [s.at('a')], folder)), 'same-file', folder)
  }
  assert.deepEqual(readdirSync(s.at('a', 'b')), [])
})

test('덮어쓰기는 파일 위에 파일만. 있던 파일의 inode와 권한이 남는다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('dest'))
  mkdirSync(s.at('dir'))
  mkdirSync(s.at('dest', 'dir'))
  s.write('conf', 'new\n')
  s.write('dest/conf', 'old\n')
  chmodSync(s.at('dest', 'conf'), 0o640)
  const inode = statSync(s.at('dest', 'conf')).ino
  assert.equal(ok(await s.work.paste(s.id, s.at('conf'), s.at('dest'), 'overwrite')), s.at('dest', 'conf'))
  const after = statSync(s.at('dest', 'conf'))
  assert.deepEqual([readFileSync(s.at('dest', 'conf'), 'utf8'), after.ino, after.mode & 0o777], ['new\n', inode, 0o640])
  assert.deepEqual(readdirSync(s.at('dest')).sort(), ['conf', 'dir'])
  assert.equal(code(await s.work.paste(s.id, s.at('dir'), s.at('dest'), 'overwrite')), 'folder-over')
  assert.equal(code(await s.work.paste(s.id, s.at('conf'), s.dir, 'overwrite')), 'same-file')
  // 링크를 거친 같은 파일
  symlinkSync(s.dir, s.at('self'))
  assert.equal(code(await s.work.paste(s.id, s.at('conf'), s.at('self'), 'overwrite')), 'same-file')
  execFileSync('ln', [s.at('conf'), s.at('dir', 'conf')])
  assert.equal(code(await s.work.paste(s.id, s.at('conf'), s.at('dir'), 'overwrite')), 'same-file')
  assert.equal(readFileSync(s.at('conf'), 'utf8'), 'new\n')
})

/** 반쯤 만들고 멈춰 있는 cp. 누구인지 적어 둔다 */
async function slowCopy(t: TestContext) {
  const s = await practice(t, { bin: true })
  mkdirSync(join(s.box, 'bin'))
  const pid = join(s.box, 'cp.pid')
  writeFileSync(join(s.box, 'bin', 'cp'), `#!/bin/sh\nfor last; do :; done\nmkdir "$last"; echo part > "$last/part"\necho $$ > '${pid}'\nexec sleep 60\n`, { mode: 0o755 })
  mkdirSync(s.at('big'))
  mkdirSync(s.at('dest'))
  const running = s.work.paste(s.id, s.at('big'), s.at('dest'), 'new')
  for (let i = 0; i < 500 && !existsSync(pid); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  const child = Number(readFileSync(pid, 'utf8'))
  const alive = (): boolean => {
    try {
      return process.kill(child, 0)
    } catch {
      return false
    }
  }
  const cleaned = async (): Promise<void> => {
    for (let i = 0; i < 300 && (alive() || readdirSync(s.at('dest')).length); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual([alive(), readdirSync(s.at('dest'))], [false, []])
  }
  return { ...s, running, cleaned }
}

test('복사를 취소하면 서버의 cp가 멈추고 임시 이름이 지워진다', { skip }, async (t) => {
  const s = await slowCopy(t)
  assert.equal(s.work.copies(), 1)
  s.work.pasteCancel(s.id)
  assert.equal(code(await s.running), 'cancelled')
  assert.equal(s.work.copies(), 0)
  await s.cleaned()
})

test('입력을 닫아도 cp가 끝나지 않으면 기다리다 스스로 끝내고, 남았을 수 있다고 말한다', { skip }, async (t) => {
  const s = await practice(t, { bin: true }, { stopMs: 300 })
  mkdirSync(join(s.box, 'bin'))
  const pid = join(s.box, 'cp.pid')
  // TERM을 무시하는 cp
  writeFileSync(join(s.box, 'bin', 'cp'), `#!/bin/sh\ntrap '' TERM\necho $$ > '${pid}'\nexec sleep 30\n`, { mode: 0o755 })
  mkdirSync(s.at('big'))
  mkdirSync(s.at('dest'))
  const running = s.work.paste(s.id, s.at('big'), s.at('dest'), 'new')
  for (let i = 0; i < 500 && !(existsSync(pid) && readFileSync(pid, 'utf8').endsWith('\n')); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  const child = Number(readFileSync(pid, 'utf8'))
  try {
    const began = Date.now()
    s.work.pasteCancel(s.id)
    const result = await running
    assert.deepEqual([code(result), !result.ok && /남았을 수 있어요/.test(result.message), s.work.copies()], ['unknown', true, 0])
    assert.ok(Date.now() - began < 3000)
  } finally {
    process.kill(child, 'SIGKILL')
  }
})

test('복사 중에 연결이 끊겨도 cp가 멈추고 치워진다', { skip }, async (t) => {
  const s = await slowCopy(t)
  s.files.closeAll()
  assert.equal(code(await s.running), 'disconnected')
  await s.cleaned()
})

test('부른 바로 뒤에 누른 취소도 듣는다. 끄기 전에 묻는 수도 처음부터 센다', { skip }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('big'))
  for (let i = 0; i < 400; i++) s.write(`big/${i}`)
  mkdirSync(s.at('dest'))
  s.write('new', 'new\n')
  s.write('dest/new', 'old\n')
  // 채널이 열리는 동안과 그 앞
  for (const wait of [undefined, 0, 5, 20, 40]) {
    for (const [source, mode] of [['big', 'new'], ['new', 'overwrite']] as const) {
      const running = s.work.paste(s.id, s.at(source), s.at('dest'), mode)
      assert.equal(s.work.copies(), 1)
      if (wait !== undefined) await new Promise((resolve) => setTimeout(resolve, wait))
      s.work.pasteCancel(s.id)
      const result = await running
      // 늦게 누른 것은 이미 끝났을 수 있다. 부른 바로 뒤의 것은 반드시 멈춘다
      if (wait === undefined) assert.equal(code(result), 'cancelled', mode)
      if (result.ok) {
        rmSync(s.at('dest', 'big'), { recursive: true, force: true })
        s.write('dest/new', 'old\n')
        continue
      }
      assert.equal(code(result), 'cancelled')
      assert.deepEqual([readdirSync(s.at('dest')), readFileSync(s.at('dest', 'new'), 'utf8')], [['new'], 'old\n'], `${mode} ${wait}`)
      assert.equal(s.work.copies(), 0)
    }
  }
})

test('덮어쓰기는 원래 파일에 쓰기 전에는 멈춘다', { skip }, async (t) => {
  const s = await practice(t, { bin: true })
  mkdirSync(join(s.box, 'bin'))
  const seen = join(s.box, 'summing')
  // cksum에서 잠깐 선다: 베낀 뒤, 덮어쓰기 앞
  writeFileSync(join(s.box, 'bin', 'cksum'), `#!/bin/sh\n: > '${seen}'\nsleep 1\nexec /usr/bin/cksum "$@"\n`, { mode: 0o755 })
  s.write('new', 'new\n')
  mkdirSync(s.at('dest'))
  s.write('dest/new', 'old\n')
  const running = s.work.paste(s.id, s.at('new'), s.at('dest'), 'overwrite')
  for (let i = 0; i < 500 && !existsSync(seen); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  s.work.pasteCancel(s.id)
  assert.equal(code(await running), 'cancelled')
  assert.deepEqual([readdirSync(s.at('dest')), readFileSync(s.at('dest', 'new'), 'utf8')], [['new'], 'old\n'])
})

test('글자가 다른 이름으로 가리켜도 폴더를 자기 안에 붙여넣지 않는다', { skip: skip || process.platform !== 'darwin' }, async (t) => {
  const s = await practice(t)
  mkdirSync(s.at('d', 'inner'), { recursive: true })
  const alias = `/System/Volumes/Data${realpathSync(s.at('d', 'inner'))}`
  assert.equal(code(await s.work.paste(s.id, s.at('d'), alias, 'new')), 'same-file')
  assert.deepEqual(readdirSync(s.at('d', 'inner')), [])
})

// 진짜 sshd로 저장하기: 무엇이 그대로여야 하는지(inode, 소유자, 권한, 링크), 이상한 경로, 그사이 바뀐 파일
import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { OpenedFile, SaveOutcome } from '../../src/shared/models/files'
import type { Result } from '../../src/shared/models/result'
import { code, filesAt, ok } from '../helpers/files'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { tempDir } from '../helpers/temp'

const root0 = process.getuid?.() === 0

async function practice(t: TestContext) {
  const root = realpathSync(tempDir())
  const at = (name: string): string => join(root, name)
  const server = await practiceSshd(t)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const { files, saved, logged } = made
  const put = (name: string, content: string | Buffer, mode = 0o644): string => {
    writeFileSync(at(name), content)
    chmodSync(at(name), mode)
    return at(name)
  }
  const open = async (path: string): Promise<OpenedFile> => ok(await files.read(saved.id, path))
  const save = (path: string, file: { ticket: number }, text: string): Promise<Result<SaveOutcome>> => files.save(saved.id, path, file.ticket, text)
  const value = async (result: Promise<Result<SaveOutcome>>) => ok(await result)
  /** 명령에 적힌 임시 파일 가운데 남은 것 */
  const temps = (): string[] => logged.flatMap((entry) => /^from='([^']+)'$/m.exec(entry.command)?.[1] ?? []).filter((path) => existsSync(path))
  return { ...made, root, at, put, open, save, value, temps }
}

test('저장해도 inode, 소유자, 권한, 링크가 그대로다. BOM과 줄바꿈도 그대로', { skip: skipSshd }, async (t) => {
  const { at, put, open, save, value, temps, logged } = await practice(t)
  const cases: [name: string, before: string, after: string, expected?: string][] = [
    ['plain', 'a\nb\n', 'a\nc\n'],
    ['bom', '\uFEFF제목\n', '새 제목\n', '\uFEFF새 제목\n'],
    ['crlf', 'a\r\nb\r\n', 'a\r\nc\r\n'],
    ['no-newline', 'x', 'y'],
    ['to-empty', 'something\n', ''],
    ['from-empty', '', '처음 쓴 글\n'],
    ['larger', 'x', `${'가나다라'.repeat(100_000)}\n`]
  ]
  for (const [name, before, after, expected = after] of cases) {
    const path = put(name, before, 0o640)
    const was = statSync(path)
    const file = await open(path)
    const done = await value(save(path, file, after))
    assert.equal(done.kind, 'saved', name)
    assert.equal(readFileSync(path, 'utf8'), expected, name)
    const now = statSync(path)
    assert.deepEqual([now.ino, now.uid, now.gid, now.mode], [was.ino, was.uid, was.gid, was.mode], name)
    // 이어서 또 저장할 수 있다
    assert.ok(done.kind === 'saved')
    assert.equal((await value(save(path, done, after))).kind, 'saved', name)
  }
  put('target', 'old\n', 0o600)
  symlinkSync(at('target'), at('link'))
  const file = await open(at('link'))
  assert.equal(file.realPath, at('target'))
  await value(save(at('link'), file, 'new\n'))
  assert.ok(lstatSync(at('link')).isSymbolicLink())
  assert.equal(readFileSync(at('target'), 'utf8'), 'new\n')
  assert.equal(statSync(at('target')).mode & 0o777, 0o600)

  assert.deepEqual(temps(), [])
  const commands = logged.filter((entry) => entry.label === '파일 저장')
  assert.ok(commands.length > 0 && commands.every((entry) => entry.requester === 'user' && entry.risk === 'change' && entry.exit === 0))
  assert.ok(!JSON.stringify(logged).includes('처음 쓴 글'), '내용은 기록에 남기지 않는다')
})

test('빈칸, 따옴표, $(), 줄바꿈, 한글이 든 경로', { skip: skipSshd }, async (t) => {
  const { root, put, open, save, value } = await practice(t)
  const names = ['a b.txt', "it's.txt", '$(touch pwned).txt', '`touch pwned2`.txt', 'line\nbreak.txt', '한글 설정.conf', '-n', 'semi;rm -rf x.txt', 'back\\slash!.txt', '{.txt']
  for (const name of names) {
    const path = put(name, 'old\n')
    const done = await value(save(path, await open(path), `new ${names.indexOf(name)}\n`))
    assert.equal(done.kind, 'saved', JSON.stringify(name))
    assert.equal(readFileSync(path, 'utf8'), `new ${names.indexOf(name)}\n`)
  }
  for (const name of ['pwned', 'pwned2']) assert.ok(!existsSync(join(root, name)) && !existsSync(name))
})

test('읽기만 되는 파일은 저장하지 않고, 쓸 수 없는 폴더 안의 쓸 수 있는 파일은 저장한다', { skip: skipSshd || root0 }, async (t) => {
  const { at, put, open, save, value } = await practice(t)
  const readonly = put('readonly', 'old', 0o444)
  const result = await save(readonly, await open(readonly), 'new')
  assert.equal(code(result), 'permission')
  assert.ok(!result.ok && result.message === '권한이 없어서 저장할 수 없어요')
  assert.equal(readFileSync(readonly, 'utf8'), 'old')

  mkdirSync(at('locked'))
  const inside = put('locked/file', 'old', 0o644)
  chmodSync(at('locked'), 0o555)
  try {
    assert.equal((await value(save(inside, await open(inside), 'new'))).kind, 'saved')
    assert.equal(readFileSync(inside, 'utf8'), 'new')
  } finally {
    chmodSync(at('locked'), 0o755)
  }
})

test('없어진 파일은 물은 뒤에 같은 권한으로 만든다. 폴더로 바뀌면 저장하지 않는다', { skip: skipSshd }, async (t) => {
  const { at, put, open, save, value, temps } = await practice(t)
  const path = put('secret', 'TOKEN=1\n', 0o600)
  const file = await open(path)
  rmSync(path)
  const gone = await value(save(path, file, 'TOKEN=2\n'))
  assert.equal(gone.kind, 'gone')
  assert.ok(!existsSync(path))
  assert.ok(gone.kind === 'gone')
  assert.equal((await value(save(path, gone, 'TOKEN=2\n'))).kind, 'saved')
  assert.equal(readFileSync(path, 'utf8'), 'TOKEN=2\n')
  assert.equal(statSync(path).mode & 0o777, 0o600)

  // 만들기로 한 사이에 누가 만들었으면 그 내용을 보이고 묻는다
  const again = put('again', 'a')
  const before = await open(again)
  rmSync(again)
  const asked = await value(save(again, before, 'mine'))
  assert.ok(asked.kind === 'gone')
  writeFileSync(again, 'theirs')
  const conflict = await value(save(again, asked, 'mine'))
  assert.ok(conflict.kind === 'conflict' && 'text' in conflict.current && conflict.current.text === 'theirs')
  assert.equal(readFileSync(again, 'utf8'), 'theirs')

  const folder = put('folder', 'x')
  const was = await open(folder)
  rmSync(folder)
  mkdirSync(folder)
  assert.equal(code(await save(folder, was, 'y')), 'not-file')
  assert.deepEqual(temps(), [])
  assert.ok(at('secret'))
})

test('그사이 바뀐 파일: 같은 초에 같은 크기여도 알고, 덮어쓰기는 본 내용에만 듣는다', { skip: skipSshd }, async (t) => {
  const { put, open, save, value, temps } = await practice(t)
  const path = put('conf', 'port=80\n')
  const file = await open(path)
  const times = statSync(path)
  writeFileSync(path, 'port=81\n')
  utimesSync(path, times.atime, times.mtime)
  const conflict = await value(save(path, file, 'port=90\n'))
  assert.ok(conflict.kind === 'conflict' && 'text' in conflict.current && conflict.current.text === 'port=81\n', JSON.stringify(conflict))
  assert.equal(readFileSync(path, 'utf8'), 'port=81\n')
  // 앞의 번호로 저장하면 또 묻는다
  assert.equal((await value(save(path, file, 'port=90\n'))).kind, 'conflict')
  // 묻는 동안 또 바뀌었으면 다시 묻는다
  const asked = await value(save(path, file, 'port=90\n'))
  assert.equal(code(await save(path, conflict, 'port=90\n')), 'stale')
  writeFileSync(path, 'port=82\n')
  const again = await value(save(path, asked, 'port=90\n'))
  assert.ok(again.kind === 'conflict' && 'text' in again.current && again.current.text === 'port=82\n')
  assert.equal((await value(save(path, again, 'port=90\n'))).kind, 'saved')
  assert.equal(readFileSync(path, 'utf8'), 'port=90\n')

  // 서버의 것이 이미 저장하려는 내용이면 저장된 것이다
  const same = await open(path)
  writeFileSync(path, 'port=443\n')
  assert.equal((await value(save(path, same, 'port=443\n'))).kind, 'saved')

  // 글자가 아닌 것, 너무 큰 것으로 바뀌면 견주지 않고 말한다
  const binary = await open(path)
  writeFileSync(path, Buffer.from([0, 1, 2]))
  const unreadable = await value(save(path, binary, 'x'))
  assert.ok(unreadable.kind === 'conflict' && 'why' in unreadable.current && unreadable.current.why === 'not-text')
  writeFileSync(path, Buffer.alloc(11 * 1024 * 1024, 'x'))
  const big = await value(save(path, unreadable, 'x'))
  assert.ok(big.kind === 'conflict' && 'why' in big.current && big.current.why === 'too-big')
  assert.equal(statSync(path).size, 11 * 1024 * 1024)
  assert.deepEqual(temps(), [])
})

test('저장하지 않는 것: 큰 파일, 넘치는 글, 지난 번호, 바뀐 서버, 짝 없는 서로게이트', { skip: skipSshd }, async (t) => {
  const { put, open, save, files, saved, data } = await practice(t)
  await data.settings.update({ files: { editMaxMB: 1 } })
  const big = put('big', Buffer.alloc(1024 * 1024 + 1, 'x'))
  assert.equal(code(await save(big, await open(big), 'y')), 'stale')

  const path = put('a', 'a')
  const file = await open(path)
  const over = await save(path, file, '한'.repeat(400_000))
  assert.ok(!over.ok && over.message === '1MB까지 저장할 수 있어요')
  assert.equal(code(await save(path, file, 'a\uD800')), 'bad-text')
  assert.equal(code(await files.save(saved.id, path, file.ticket + 1, 'y')), 'stale')
  assert.equal(code(await files.save(saved.id, `${path}x`, file.ticket, 'y')), 'stale')

  const current = data.servers.get(saved.id)!
  const changed = await data.servers.setHostKey(current.id, { type: 'ssh-ed25519', fingerprint: 'SHA256:other' })
  assert.ok(changed.ok && changed.value)
  assert.equal(code(await save(path, file, 'y')), 'server-changed')
  assert.equal(readFileSync(path, 'utf8'), 'a')
})

test('본 뒤에 링크로 바뀐 파일에는 쓰지 않는다. 링크로 연 파일은 연 때의 곳에 쓴다', { skip: skipSshd }, async (t) => {
  const { at, put, open, save, value, temps } = await practice(t)
  const path = put('conf', 'mine\n')
  const file = await open(path)
  put('victim', 'mine\n')
  rmSync(path)
  symlinkSync(at('victim'), path)
  assert.equal(code(await save(path, file, 'new\n')), 'not-file')
  assert.equal(readFileSync(at('victim'), 'utf8'), 'mine\n')

  put('first', 'one\n')
  put('second', 'one\n')
  symlinkSync(at('first'), at('link'))
  const opened = await open(at('link'))
  rmSync(at('link'))
  symlinkSync(at('second'), at('link'))
  assert.equal((await value(save(at('link'), opened, 'two\n'))).kind, 'saved')
  assert.deepEqual([readFileSync(at('first'), 'utf8'), readFileSync(at('second'), 'utf8')], ['two\n', 'one\n'])
  assert.deepEqual(temps(), [])
})

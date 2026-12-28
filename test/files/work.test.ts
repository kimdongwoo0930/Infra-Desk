// 파일 작업: 새로 만들기와 이름 바꾸기. 임시 폴더(상자) 밖에 쓰지 못하는 sshd에서만 돈다(boxed-sshd.ts)
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { checkFileName, freeName, splitName } from '../../src/shared/rules/fileName'
import { skipBoxed } from '../helpers/boxed-sshd'
import { code, ok } from '../helpers/files'
import { practice } from '../helpers/work'

const skip = skipBoxed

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

test('상자 안에서도 저장은 /tmp의 임시 파일로 간다(로그인 폴더로 물러나지 않는다)', { skip }, async (t) => {
  const s = await practice(t)
  const path = s.write('a.conf', 'port=80\n')
  const file = ok(await s.files.read(s.id, path))
  assert.equal(ok(await s.files.save(s.id, path, file.ticket, 'port=81\n')).kind, 'saved')
  assert.equal(readFileSync(path, 'utf8'), 'port=81\n')
  const temps = s.logged.flatMap((entry) => entry.command.match(/\/tmp\/infradesk-[0-9a-f]{24}/g) ?? [])
  assert.ok(temps.length > 0, JSON.stringify(s.logged.map((entry) => entry.command)))
  assert.deepEqual(temps.filter((temp) => existsSync(temp)), [])
})

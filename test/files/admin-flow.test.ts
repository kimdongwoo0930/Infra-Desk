// 관리자 권한으로 보고 저장하는 흐름. sftp-server를 sandbox-exec로 띄워 한 폴더만 못 보게 하고, 가짜 sudo가 띄운 것은
// 그 밖에서 돈다. 진짜 root 없이 "그냥은 거절, 관리자 통로로는 됨"이 된다. sandbox-exec가 있는 맥에서만
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { code, filesAt, ok, type FilesOptions } from '../helpers/files'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { tempDir } from '../helpers/temp'

const skip = skipSshd || process.platform !== 'darwin'
const PASSWORD = 'MARK-7f3a9c-sudo-pass'

async function practice(t: TestContext, { mode = 'password' as SudoMode, linux = true, ...options }: FilesOptions & { mode?: SudoMode; linux?: boolean } = {}) {
  const root = realpathSync(tempDir())
  const vault = join(root, 'vault')
  mkdirSync(vault)
  const path = join(vault, 'conf')
  writeFileSync(path, 'port=80\n')
  const sudo = fakeSudo(mode, PASSWORD)
  const profile = join(root, 'deny.sb')
  writeFileSync(profile, `(version 1)(allow default)(deny file-read-data (subpath "${vault}"))(deny file-write* (subpath "${vault}"))`)
  // 맥의 보호로 보지 않게 리눅스인 척한다
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 })
  const server = await practiceSshd(t, {
    subsystem: () => `/usr/bin/sandbox-exec -f ${profile} /usr/libexec/sftp-server`,
    path: () => `${linux ? `${bin}:` : ''}/usr/bin:/bin:/usr/sbin:/sbin`
  })
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts, sudo: sudo.path, ...options }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const id = made.saved.id
  return { ...made, id, root, vault, path, sudo, server, unlock: () => made.files.unlock(id, PASSWORD) }
}

/** dir 아래의 모든 파일 내용 */
const everything = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'))
    .join('\n')

test('거절되면 권한이 필요하다고 하고, 비밀번호를 받은 뒤에는 열고 저장한다. 비밀번호는 어디에도 남지 않는다', { skip }, async (t) => {
  const s = await practice(t)
  const denied = await s.files.list(s.id, s.vault)
  assert.deepEqual([code(denied), !denied.ok && denied.message], ['need-admin', '권한이 필요해요'])
  assert.equal(code(await s.files.read(s.id, s.path)), 'need-admin')
  assert.equal(ok(await s.files.sudoAsks(s.id)), true)
  ok(await s.unlock())
  assert.equal(ok(await s.files.list(s.id, s.vault)).admin, true)
  const file = ok(await s.files.read(s.id, s.path))
  assert.equal(file.admin, true)
  assert.equal(await s.files.check(s.id, s.path), 'same')
  // 관리자 권한으로 연 것은 그렇게 하겠다고 해야 저장한다
  assert.equal(code(await s.files.save(s.id, s.path, file.ticket, 'port=81\n')), 'need-admin')
  const saved = ok(await s.files.save(s.id, s.path, file.ticket, 'port=81\n', true))
  assert.equal(saved.kind, 'saved')
  assert.equal(readFileSync(s.path, 'utf8'), 'port=81\n')

  const temps = s.logged.flatMap((entry) => entry.command.match(/\/tmp\/infradesk-[0-9a-f]{24}/g) ?? [])
  assert.ok(temps.length > 0)
  assert.deepEqual(temps.filter((temp) => existsSync(temp)), [])
  // 비밀번호는 sudo의 표준 입력에만 갔다
  assert.ok(s.sudo.received().every((line) => line === PASSWORD))
  const seen = [JSON.stringify(s.logged), s.sudo.calls().join('\n'), everything(s.vault), everything(s.home), everything(s.server.dir).replace(/^$/, '')]
  for (const text of seen) assert.ok(!text.includes('MARK-7f3a9c'))
})

test('다른 사람이 고쳤으면 다툼, 지워졌으면 없어짐이고 새로 만들 수 있다', { skip }, async (t) => {
  const s = await practice(t)
  ok(await s.unlock())
  const file = ok(await s.files.read(s.id, s.path))
  writeFileSync(s.path, 'port=99\n')
  const conflict = ok(await s.files.save(s.id, s.path, file.ticket, 'port=81\n', true))
  assert.ok(conflict.kind === 'conflict' && conflict.current && 'text' in conflict.current && conflict.current.text.includes('99'), JSON.stringify(conflict))
  assert.equal(readFileSync(s.path, 'utf8'), 'port=99\n')
  rmSync(s.path)
  const gone = ok(await s.files.save(s.id, s.path, conflict.ticket, 'port=81\n', true))
  assert.ok(gone.kind === 'gone', JSON.stringify(gone))
  assert.equal(ok(await s.files.save(s.id, s.path, gone.ticket, 'port=81\n', true)).kind, 'saved')
  assert.equal(readFileSync(s.path, 'utf8'), 'port=81\n')
})

test('쉬는 통로는 닫고, 기억한 비밀번호로 묻지 않고 다시 연다. 잊은 뒤에는 다시 묻는다', { skip }, async (t) => {
  const s = await practice(t, { adminChannelIdleMs: 50 })
  ok(await s.unlock())
  ok(await s.files.list(s.id, s.vault))
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(ok(await s.files.list(s.id, s.vault)).admin, true)
  assert.equal(s.sudo.received().length, 2)
  s.files.forgetAdmin()
  assert.equal(code(await s.files.list(s.id, s.vault)), 'need-admin')
})

test('비밀번호가 바뀌었으면 지우고 다시 묻는다. 두 번 보내지 않는다', { skip }, async (t) => {
  const s = await practice(t, { adminChannelIdleMs: 50 })
  ok(await s.unlock())
  writeFileSync(join(s.sudo.path, '..', 'password'), 'changed\n')
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(code(await s.files.list(s.id, s.vault)), 'need-admin')
  assert.equal(s.files.remembersAdmin(s.id), false)
  assert.equal(s.sudo.received().length, 2)
})

test('묻지 않는 sudo면 바로 열고 저장한다', { skip }, async (t) => {
  const s = await practice(t, { mode: 'nopasswd' })
  assert.equal(ok(await s.files.list(s.id, s.vault)).admin, true)
  const file = ok(await s.files.read(s.id, s.path))
  assert.equal(ok(await s.files.save(s.id, s.path, file.ticket, 'port=81\n', true)).kind, 'saved')
  assert.equal(readFileSync(s.path, 'utf8'), 'port=81\n')
  assert.equal(s.files.remembersAdmin(s.id), false)
})

test('맥에서 내 것이고 권한이 있는데 거절되면 맥의 보호다. 비밀번호를 묻지 않는다', { skip }, async (t) => {
  const s = await practice(t, { linux: false })
  const result = await s.files.list(s.id, s.vault)
  assert.deepEqual([code(result), !result.ok && result.message], ['mac-protected', '맥이 이 폴더를 보호하고 있어요'])
  assert.ok(s.sudo.calls().every((call) => call.startsWith('-n ')))
})

test('sudo가 없으면 권한 없음이다', { skip }, async (t) => {
  const s = await practice(t, { sudo: '/nonexistent/infradesk-test-sudo' })
  assert.equal(code(await s.files.list(s.id, s.vault)), 'permission')
})

test('그냥 저장이 권한 없음이면 관리자 권한을 권한다', { skip }, async (t) => {
  const s = await practice(t)
  const open = join(s.root, 'readonly')
  writeFileSync(open, 'a\n')
  chmodSync(open, 0o400)
  const file = ok(await s.files.read(s.id, open))
  assert.equal(code(await s.files.save(s.id, open, file.ticket, 'b\n')), 'need-admin')
  assert.equal(statSync(open).mode & 0o777, 0o400)
})

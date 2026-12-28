// 명령을 돌리지 않는 계정(ForceCommand)과, 저절로 하는 확인. 진짜 sshd로
import assert from 'node:assert/strict'
import { chmodSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { cksum } from '../../src/main/ssh/files/cksum'
import { code, filesAt, ok } from '../helpers/files'
import { practiceSshd, skipSshd, type PracticeOptions } from '../helpers/sftp-sshd'
import { tempDir } from '../helpers/temp'

async function practice(t: TestContext, options: PracticeOptions = {}) {
  const root = realpathSync(tempDir())
  const server = await practiceSshd(t, options)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const path = join(root, 'conf')
  writeFileSync(path, 'port=80\n')
  return { ...made, root, path }
}

// 무엇을 보내도 sftp-server만 돌고 0으로 끝난다. 길이가 같으면 크기로는 가를 수 없다
test('sftp만 되는 계정에서는 저장했다고 하지 않는다. 원래 파일은 그대로고 임시 파일도 남지 않는다', { skip: skipSshd }, async (t) => {
  const { files, saved, path, logged } = await practice(t, { lines: ['ForceCommand internal-sftp'] })
  const temps = (): string[] => readdirSync('/tmp').filter((name) => name.startsWith('infradesk-'))
  const before = temps()
  for (let i = 0; i < 3; i++) {
    const file = ok(await files.read(saved.id, path))
    const result = await files.save(saved.id, path, file.ticket, 'port=81\n')
    assert.deepEqual([code(result), !result.ok && result.message], ['no-command', '이 서버에서는 저장할 수 없어요'])
  }
  assert.equal(readFileSync(path, 'utf8'), 'port=80\n')
  const made = logged.flatMap((entry) => /^from='\/tmp\/(infradesk-[0-9a-f]{24})'$/m.exec(entry.command)?.[1] ?? [])
  assert.deepEqual(temps().filter((name) => made.includes(name) && !before.includes(name)), [])
  assert.equal(made.length, 3)
})

test('기록에 파일 내용의 cksum이 남지 않는다', { skip: skipSshd }, async (t) => {
  const { files, saved, path, logged } = await practice(t)
  const file = ok(await files.read(saved.id, path))
  assert.equal(ok(await files.save(saved.id, path, file.ticket, 'port=81\n')).kind, 'saved')
  const written = JSON.stringify(logged)
  assert.ok(written.includes('(가림)'))
  assert.ok(!written.includes(cksum(Buffer.from('port=80\n'))) && !written.includes(cksum(Buffer.from('port=81\n'))))
})

test('저절로 하는 확인은 파일 연결이 열려 있을 때만 한다. 새로 로그인하지 않는다', { skip: skipSshd }, async (t) => {
  let idle = 60_000
  const root = realpathSync(tempDir())
  const server = await practiceSshd(t)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const { files, saved } = await filesAt(t, server.port, { knownHosts, idleMs: () => idle }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const path = join(root, 'conf')
  writeFileSync(path, 'a\n')
  ok(await files.read(saved.id, path))
  assert.equal(await files.check(saved.id, path), 'same')
  idle = 1
  ok(await files.read(saved.id, path))
  const deadline = Date.now() + 5000
  while (files.count() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(await files.check(saved.id, path), null)
  assert.equal(files.count(), 0)
})

test('쓸 수 없는 폴더에 없어진 파일을 새로 만들려 하면 그렇게 말하고 임시 파일을 남기지 않는다', { skip: skipSshd || process.getuid?.() === 0 }, async (t) => {
  const { files, saved, root, path, logged } = await practice(t)
  const file = ok(await files.read(saved.id, path))
  rmSync(path)
  const gone = ok(await files.save(saved.id, path, file.ticket, 'port=81\n'))
  assert.ok(gone.kind === 'gone')
  chmodSync(root, 0o500)
  const before = new Set(readdirSync('/tmp'))
  const result = await files.save(saved.id, path, gone.ticket, 'port=81\n')
  chmodSync(root, 0o700)
  assert.deepEqual([code(result), !result.ok && result.message], ['no-create', '이 폴더에 쓸 권한이 없어요'])
  // 임시 자리를 만들 수 없어서 명령은 보내지 않는다. 새 내용의 임시 파일도 지웠다
  assert.ok(!logged.some((entry) => entry.command.includes('infradesk-')))
  // 다른 시험도 /tmp를 같이 써서, 새로 생긴 것 가운데 이 내용이 든 것만 본다
  const left = readdirSync('/tmp').filter((name) => {
    if (!name.startsWith('infradesk-') || before.has(name)) return false
    try {
      return readFileSync(`/tmp/${name}`, 'utf8') === 'port=81\n'
    } catch {
      return false
    }
  })
  assert.deepEqual(left, [])
})

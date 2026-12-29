// 진짜 sshd의 SFTP로 폴더 읽기. 임시 설정·키·폴더, 127.0.0.1, 사용자 권한. sshd가 없으면 건너뛴다
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { filesAt, code, ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { tempDir } from '../helpers/temp'

test('진짜 sshd: 로그인 폴더, 이름, 링크, 권한 없음, 폴더 아님, 많은 항목', { skip: skipSshd }, async (t) => {
  const root = realpathSync(tempDir())
  const at = (name: string): string => join(root, name)
  for (const dir of ['sub', 'empty', 'locked', 'many']) mkdirSync(at(dir))
  const odd = ['.hidden', '한글 이름.txt', "it's \"quoted\".log", 'a  b', 'new\nline']
  for (const name of odd) writeFileSync(at(name), 'x')
  writeFileSync(at('sub/inner'), 'x')
  symlinkSync(at('sub'), at('to-dir'))
  symlinkSync(at('.hidden'), at('to-file'))
  symlinkSync(at('nowhere'), at('broken'))
  symlinkSync(at('self'), at('self'))
  chmodSync(at('locked'), 0)
  /** 가운데서 실패해도 연결이 남지 않게, 권한을 돌려놓아 임시 폴더가 지워지게 */
  let close = (): void => {}
  try {
    for (let i = 0; i < 3000; i++) writeFileSync(at(`many/f${i}`), '')

    const server = await practiceSshd(t)
    const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
    const { files, saved } = await filesAt(t, server.port, { knownHosts }, { kind: 'key-path', path: server.key.path }, userInfo().username)
    close = () => files.closeAll()

    assert.equal(ok(await files.home(saved.id)), userInfo().homedir)

    const list = ok(await files.list(saved.id, root))
    const by = new Map(list.entries.map((e) => [e.name, e]))
    for (const name of odd) assert.equal(by.get(name)?.kind, 'file', name)
    assert.deepEqual(['to-dir', 'to-file', 'broken', 'self'].map((n) => [by.get(n)?.kind, by.get(n)?.linkTo]), [['link', 'dir'], ['link', 'file'], ['link', 'broken'], ['link', 'broken']])
    assert.equal(by.get('sub')?.kind, 'dir')
    assert.equal(by.get('.hidden')?.uid, process.getuid!())
    assert.equal(by.get('.hidden')!.mode & 0o170000, 0o100000)
    assert.equal(list.entries.length, odd.length + 8)

    assert.deepEqual(ok(await files.list(saved.id, at('to-dir'))).entries.map((e) => e.path), [at('to-dir/inner')])
    assert.deepEqual(ok(await files.list(saved.id, at('empty'))), { path: at('empty'), entries: [], truncated: false })
    const many = ok(await files.list(saved.id, at('many')))
    assert.deepEqual([many.entries.length, many.truncated], [3000, false])

    const failure = async (name: string): Promise<string> => code(await files.list(saved.id, at(name)))
    // root로 돌리면 권한이 막지 않는다
    if (process.getuid!() !== 0) assert.equal(await failure('locked'), 'permission')
    assert.equal(await failure('.hidden'), 'not-dir')
    assert.equal(await failure('.hidden/x'), 'not-found')
    assert.equal(await failure('nowhere'), 'not-found')
    assert.equal(await failure('self'), 'not-found')
    assert.equal(files.count(), 1)

    files.closeAll()
    await until(() => files.count() === 0, '닫힘')
  } finally {
    close()
    chmodSync(at('locked'), 0o700)
  }
})

// 진짜 sshd의 SFTP로 파일 읽기: 글자와 줄바꿈, 상한, 큰 파일의 앞뒤, 링크, 열지 않는 것
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { OpenedFile } from '../../src/shared/models/files'
import { code, filesAt, ok } from '../helpers/files'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { tempDir } from '../helpers/temp'

const MiB = 1024 * 1024
const whole = (file: OpenedFile): string => (file.content.kind === 'whole' ? file.content.text : assert.fail('통째가 아니에요'))
const ends = (file: OpenedFile) => (file.content.kind === 'ends' ? file.content : assert.fail('앞뒤가 아니에요'))

test('진짜 sshd: 파일 읽기', { skip: skipSshd }, async (t) => {
  const root = realpathSync(tempDir())
  const at = (name: string): string => join(root, name)
  const put = (name: string, content: string | Buffer): void => writeFileSync(at(name), content)
  put('empty', '')
  put('bom', '\uFEFF제목\n')
  put('crlf', 'a\r\nb\r\n')
  put('mixed', 'a\r\nb\nc\r\n')
  put('lone-cr', 'a\rb\r\n')
  put('korean', '한글 👨‍👩‍👧 끝')
  const exact = Buffer.alloc(MiB, 'x')
  put('exact', exact)
  put('over', Buffer.alloc(MiB + 1, 'x'))
  const lines = Array.from({ length: 60_000 }, (_, i) => `${i} 한글 줄 ${'가'.repeat(5)}\n`).join('')
  put('big', lines)
  put('long-line', '한'.repeat(600_000))
  put('binary', Buffer.from([1, 0, 2]))
  put('latin1', Buffer.from([0x63, 0x61, 0x66, 0xe9]))
  put('locked', 'x')
  chmodSync(at('locked'), 0)
  mkdirSync(at('dir'))
  symlinkSync(at('crlf'), at('link'))
  symlinkSync('/dev/zero', at('zero'))
  symlinkSync(at('nowhere'), at('broken'))
  execFileSync('mkfifo', [at('pipe')])

  const server = await practiceSshd(t)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const { files, saved, data } = await filesAt(t, server.port, { knownHosts }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  await data.settings.update({ files: { editMaxMB: 1 } })
  const read = async (name: string): Promise<OpenedFile> => ok(await files.read(saved.id, at(name)))
  const failure = async (name: string): Promise<string> => code(await files.read(saved.id, at(name)))

  const empty = await read('empty')
  assert.deepEqual([whole(empty), empty.size, empty.eol, empty.bom, empty.uid], ['', 0, 'lf', false, process.getuid!()])
  const bom = await read('bom')
  assert.deepEqual([whole(bom), bom.bom, bom.size], ['제목\n', true, 10])
  assert.deepEqual([(await read('crlf')).eol, (await read('mixed')).eol, (await read('lone-cr')).eol], ['crlf', 'mixed', 'mixed'])
  assert.equal(whole(await read('korean')), '한글 👨‍👩‍👧 끝')
  assert.equal(whole(await read('link')), 'a\r\nb\r\n')

  assert.equal(whole(await read('exact')).length, MiB)
  assert.equal(files.snapshot(saved.id, at('exact'))!.hash, createHash('sha256').update(exact).digest('hex'))
  const over = ends(await read('over'))
  assert.deepEqual([over.head.length, over.tail.length, over.skipped], [256 * 1024, 256 * 1024, MiB + 1 - 512 * 1024])
  assert.equal(files.snapshot(saved.id, at('over'))!.hash, undefined)

  // 줄 가운데서도 글자 가운데서도 자르지 않는다
  const big = await read('big')
  const { head, tail, skipped } = ends(big)
  assert.ok(lines.startsWith(head) && head.endsWith('\n') && lines.endsWith(tail) && /^\d+ 한글/.test(tail))
  assert.equal(Buffer.byteLength(head) + Buffer.byteLength(tail) + skipped, big.size)
  assert.equal(big.size, Buffer.byteLength(lines))
  const long = ends(await read('long-line'))
  assert.match(long.head, /^한+$/)
  assert.match(long.tail, /^한+$/)

  assert.deepEqual([await failure('binary'), await failure('latin1')], ['not-text', 'not-utf8'])
  assert.deepEqual([await failure('dir'), await failure('pipe'), await failure('zero')], ['not-file', 'not-file', 'not-file'])
  assert.deepEqual([await failure('nowhere'), await failure('broken')], ['not-found', 'not-found'])
  if (process.getuid!() !== 0) assert.equal(await failure('locked'), 'permission')
  // 열지 않은 것은 기억하지 않는다
  assert.equal(files.snapshot(saved.id, at('pipe')), undefined)
  files.drop(saved.id, at('exact'))
  assert.equal(files.snapshot(saved.id, at('exact')), undefined)
  // FIFO를 거절한 뒤에도 같은 연결이 멀쩡하다
  assert.equal(whole(await read('crlf')), 'a\r\nb\r\n')
  files.closeAll()
})

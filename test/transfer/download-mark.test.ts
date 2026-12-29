// 받은 파일의 "인터넷에서 받음" 표시. 맥의 xattr로 읽어 확인한다. 받는 폴더는 임시 폴더
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { markDownloadCommand } from '../../src/main/commands/pc'
import { createMarker } from '../../src/main/localFiles/quarantine'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { cutAt, line, options, slow, SIZE } from './resume-setup'
import { boxed } from './setup'

const skip = skipBoxed || process.platform !== 'darwin'

/** 붙은 표시의 값. 없으면 undefined. -s: 링크를 따라가지 않는다 */
const mark = (path: string): string | undefined => {
  const got = spawnSync('/usr/bin/xattr', ['-p', '-s', 'com.apple.quarantine', path], { encoding: 'utf8' })
  return got.status === 0 ? got.stdout.trim() : undefined
}
const SHAPE = /^0081;[0-9a-f]{8};InfraDesk;[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/

test('새 파일, 빈 파일, 읽기 전용, 덮어쓰기, 번호, 폴더 안의 파일에 붙고 폴더에는 안 붙는다. 서버의 것은 값에 없다', { skip }, async (t) => {
  const s = await boxed(t)
  const names = ['plain', 'empty', '한글 이름', 'it\'s "q"', '-rf', 'readonly', 'over', 'twice']
  for (const name of names) writeFileSync(s.at(name), name === 'empty' ? '' : name)
  chmodSync(s.at('readonly'), 0o444)
  mkdirSync(s.at("폴더 '-"))
  writeFileSync(s.at("폴더 '-", '-안'), 'in')
  writeFileSync(s.local('over'), 'old')
  writeFileSync(s.local('twice'), 'old')
  const look = ok(await s.transfers.look(s.id, [...names, "폴더 '-"].map((name) => s.at(name))))
  const answers = look.same.map(({ key, name }) => (name === 'over' ? { key, do: 'overwrite' as const } : { key, do: 'rename' as const, name: 'twice (1)' }))
  ok(await s.transfers.start(s.id, look.ticket, answers))
  const lines = await s.settled()
  assert.ok(lines.every((one) => one.state === 'done' && one.marked))

  const got = [...names.filter((name) => name !== 'twice'), 'twice (1)', "폴더 '-/-안"].map((name) => mark(s.local(name)))
  for (const value of got) assert.match(value ?? '', SHAPE)
  // 파일마다 새 UUID
  assert.equal(new Set(got.map((value) => value!.split(';')[3])).size, got.length)
  assert.equal(statSync(s.local('readonly')).mode & 0o777, 0o444)
  assert.equal(mark(s.local("폴더 '-")), undefined)
  assert.equal(mark(s.local('twice')), undefined)
})

test('끄면 붙이지 않고, 바꾼 설정은 그 뒤에 받는 것부터다', { skip }, async (t) => {
  const s = await boxed(t)
  for (const name of ['off', 'on']) writeFileSync(s.at(name), name)
  await s.data.settings.update({ files: { markDownloads: false } })
  const [first] = await s.get([s.at('off')])
  assert.deepEqual([first!.state, first!.marked, mark(s.local('off'))], ['done', undefined, undefined])
  await s.data.settings.update({ files: { markDownloads: true } })
  await s.get([s.at('on')])
  assert.match(mark(s.local('on')) ?? '', SHAPE)
  assert.equal(mark(s.local('off')), undefined)
})

test('못 붙여도 받기는 끝나고, 경로 없이 한 번만 남긴다', { skip }, async (t) => {
  const warned: unknown[][] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => void warned.push(args))
  for (const command of [() => ({ file: '/nonexistent/xattr', args: [] }), () => ({ file: '/usr/bin/false', args: [] })]) {
    warned.length = 0
    const s = await boxed(t, { marker: createMarker(command) })
    for (const name of ['a', 'b', 'c']) writeFileSync(s.at(name), name)
    const lines = await s.get(['a', 'b', 'c'].map((name) => s.at(name)))
    assert.ok(lines.every((one) => one.state === 'done' && !one.marked))
    assert.equal(warned.length, 1)
    assert.ok(!String(warned[0]).includes(s.into) && !String(warned[0]).includes('nonexistent'), String(warned[0]))
  }
})

test('명령은 맥에만 있고, 링크는 따라가지 않는다', { skip: process.platform !== 'darwin' }, async () => {
  for (const os of ['windows', 'linux'] as const) assert.equal(markDownloadCommand('/x', 1, 'a', os), undefined)
  const folder = tempDir()
  writeFileSync(join(folder, 'target'), 'x')
  symlinkSync('target', join(folder, 'link'))
  const made = markDownloadCommand(join(folder, 'link'), 1_700_000_000, 'abc', 'mac')!
  execFileSync(made.file, made.args)
  assert.equal(mark(join(folder, 'link')), '0081;6553f100;InfraDesk;ABC')
  assert.equal(mark(join(folder, 'target')), undefined)
})

test('이어 받은 파일에도 붙는다', { skip }, async (t) => {
  const s = await boxed(t, options, { slow })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await cutAt(s, SIZE / 2)
  s.transfers.resume(line(s).id)
  await until(() => line(s).state === 'done', '끝남', 20_000)
  assert.match(mark(s.local('big')) ?? '', SHAPE)
})

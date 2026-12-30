// 받은 파일의 "인터넷에서 받음" 표시. 맥의 xattr로 읽어 확인한다. 받는 폴더는 임시 폴더
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { stops } from './stuck'

const skip = skipBoxed || process.platform !== 'darwin'

/** 붙은 표시의 값. 없으면 undefined. -s: 링크를 따라가지 않는다 */
const mark = (path: string): string | undefined => {
  const got = spawnSync('/usr/bin/xattr', ['-p', '-s', 'com.apple.quarantine', path], { encoding: 'utf8' })
  return got.status === 0 ? got.stdout.trim() : undefined
}
const SHAPE = /^0081;[0-9a-f]{8};InfraDesk;[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/

test('새 파일, 빈 파일, 읽기 전용, 덮어쓰기, 번호, 폴더와 그 안의 파일에 붙는다. 서버의 것은 값에 없다', { skip }, async (t) => {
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
  assert.match(mark(s.local("폴더 '-")) ?? '', SHAPE)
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

/** X.app/Contents/MacOS/run과, 합칠 폴더(had) 안의 있던 폴더(old)와 새 폴더(new) */
function appTree(at: (...names: string[]) => string): void {
  mkdirSync(at('top', 'X.app', 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(at('top', 'X.app', 'Contents', 'MacOS', 'run'), '#!/bin/sh\n', { mode: 0o755 })
  mkdirSync(at('top', 'hollow'))
  mkdirSync(at('had', 'old'), { recursive: true })
  mkdirSync(at('had', 'new'))
  writeFileSync(at('had', 'old', 'f'), 'f')
}
const MADE = ['top', 'top/X.app', 'top/X.app/Contents', 'top/X.app/Contents/MacOS', 'top/X.app/Contents/MacOS/run', 'top/hollow', 'had/new', 'had/old/f']
const HAD = ['had', 'had/old']

for (const on of [true, false]) {
  test(on ? '폴더째 받으면 새로 만든 폴더 모두에 붙고, 합친 폴더에는 안 붙는다' : '끄면 폴더에도 안 붙인다', { skip }, async (t) => {
    const s = await boxed(t)
    appTree(s.at)
    mkdirSync(s.local('had', 'old'), { recursive: true })
    writeFileSync(s.local('had', 'old', 'mine'), 'mine')
    await s.data.settings.update({ files: { markDownloads: on } })
    const look = ok(await s.transfers.look(s.id, [s.at('top'), s.at('had')]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'merge' as const }))))
    const lines = await s.settled()
    assert.deepEqual(lines.map((one) => [one.state, one.marked]), [['done', on || undefined], ['done', on || undefined]])
    for (const name of MADE) assert.equal(SHAPE.test(mark(s.local(name)) ?? ''), on, name)
    for (const name of HAD) assert.equal(mark(s.local(name)), undefined, name)
  })
}

test('합치려는 있던 폴더가 비어 있으면 거기에도 붙인다. 만들고 붙이기 전에 꺼졌을 수 있다', { skip }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('had', 'old'), { recursive: true })
  writeFileSync(s.at('had', 'old', 'f'), 'f')
  mkdirSync(s.local('had'))
  const look = ok(await s.transfers.look(s.id, [s.at('had')]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'merge' as const }))))
  const [done] = await s.settled()
  assert.deepEqual([done!.state, done!.marked], ['done', true])
  assert.match(mark(s.local('had')) ?? '', SHAPE)
})

test('파일 없이 폴더만 받은 줄도 붙였다고 센다', { skip }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('bare', 'in'), { recursive: true })
  const [done] = await s.get([s.at('bare')])
  assert.deepEqual([done!.state, done!.files, done!.marked], ['done', 0, true])
  assert.match(mark(s.local('bare', 'in')) ?? '', SHAPE)
})

test('이어 받으면 앞에서 만든 폴더에 다시 붙이고, 있던 폴더에는 안 붙인다', { skip }, async (t) => {
  const s = await boxed(t, options, { slow })
  mkdirSync(s.at('had', 'old'), { recursive: true })
  mkdirSync(s.at('had', 'new'))
  writeFileSync(s.at('had', 'old', 'big'), randomBytes(SIZE))
  mkdirSync(s.local('had', 'old'), { recursive: true })
  writeFileSync(s.local('had', 'old', 'mine'), 'mine')
  const look = ok(await s.transfers.look(s.id, [s.at('had')]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'merge' as const }))))
  await cutAt(s, SIZE / 2)
  // 만들고 붙이기 전에 꺼진 것처럼
  execFileSync('/usr/bin/xattr', ['-d', 'com.apple.quarantine', s.local('had', 'new')])
  s.transfers.resume(line(s).id)
  await until(() => line(s).state === 'done', '끝남', 20_000)
  assert.match(mark(s.local('had', 'new')) ?? '', SHAPE)
  assert.match(mark(s.local('had', 'old', 'big')) ?? '', SHAPE)
  for (const name of HAD) assert.equal(mark(s.local(name)), undefined, name)
})

for (const how of ['취소', '끊김'] as const) {
  test(`표시를 붙이는 동안 ${how}이면 있던 파일은 그대로다`, { skip }, async (t) => {
    const real = createMarker()
    let calls = 0
    let release = (): void => {}
    const held = new Promise<void>((done) => (release = done))
    const s = await boxed(t, { marker: async (path) => (++calls === 1 && (await held), real(path)) }, { slow: {} })
    writeFileSync(s.at('conf'), 'new')
    writeFileSync(s.local('conf'), 'old!')
    const look = ok(await s.transfers.look(s.id, [s.at('conf')]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
    await until(() => calls === 1, '붙이는 중')
    if (how === '취소') s.transfers.cancel(line(s).id)
    else s.proxy!.cut()
    await until(() => line(s).state === (how === '취소' ? 'cancelled' : 'paused'), '그만둠')
    release()
    // 취소는 임시 파일을 지우고, 끊긴 것은 다 받은 것을 둔다
    if (how === '취소') await until(() => !s.files().some((name) => name.endsWith('.part')), '임시 파일이 치워짐')
    else await new Promise((done) => setTimeout(done, 200))
    assert.equal(readFileSync(s.local('conf'), 'utf8'), 'old!')
    if (how === '취소') return
    s.transfers.resume(line(s).id)
    await until(() => line(s).state === 'done', '끝남')
    assert.equal(readFileSync(s.local('conf'), 'utf8'), 'new')
    assert.match(mark(s.local('conf')) ?? '', SHAPE)
  })
}

test('큰 파일은 붙이는 동안 끊겨도 받은 임시 파일을 두고 이어 한다', { skip }, async (t) => {
  const real = createMarker()
  let calls = 0
  let release = (): void => {}
  const held = new Promise<void>((done) => (release = done))
  const s = await boxed(t, { ...options, marker: async (path) => (++calls === 1 && (await held), real(path)) }, { slow: {} })
  writeFileSync(s.at('big'), randomBytes(SIZE))
  const look = ok(await s.transfers.look(s.id, [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => calls === 1, '붙이는 중', 20_000)
  s.proxy!.cut()
  await stops(() => line(s).state === 'paused', '멈춤')
  release()
  await new Promise((done) => setTimeout(done, 200))
  assert.ok(!s.files().includes('big'))
  assert.equal(s.files().filter((name) => name.endsWith('.part')).length, 1)
  const before = s.proxy!.moved.down
  s.transfers.resume(line(s).id)
  await until(() => line(s).state === 'done', '끝남', 20_000)
  assert.ok(s.proxy!.moved.down - before < SIZE / 2, '다시 받지 않는다')
  assert.match(mark(s.local('big')) ?? '', SHAPE)
})

// 명령 기록 파일. 임시 폴더에만 쓴다
import assert from 'node:assert/strict'
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCommandLog, type CommandLogOptions } from '../../src/main/log/commandLog'
import type { CommandEntry } from '../../src/main/log/record'
import type { Problem } from '../../src/shared/models/app'
import { PASSWORD } from '../helpers/ssh-auth'
import { password, server, setup } from '../helpers/pool'
import { tempDir, unixModes } from '../helpers/temp'

const entry = (more: Partial<CommandEntry> = {}): CommandEntry => ({
  server: { id: 'id-1', name: '맥미니' },
  requester: 'app',
  risk: 'read',
  label: '서버 정보 읽기',
  command: 'uname -a',
  result: 'ok',
  exit: 0,
  ms: 12,
  ...more
})

/** 날짜는 이 PC의 달력으로 만든다 */
function open(t: TestContext, options: Partial<CommandLogOptions> = {}) {
  const dir = join(tempDir(), 'logs')
  const problems: Problem[] = []
  const clock = { now: new Date(2026, 2, 31, 23, 59), keepDays: 30 }
  const log = createCommandLog({ dir, keepDays: () => clock.keepDays, report: (p) => problems.push(p), now: () => clock.now, ...options })
  t.after(() => log.stop())
  const file = (day = '2026-03-31'): string => join(dir, `commands-${day}.jsonl`)
  const lines = (day?: string): Record<string, unknown>[] =>
    readFileSync(file(day), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
  return { dir, log, problems, clock, file, lines }
}

const mode = (path: string): number => statSync(path).mode & 0o777

test('한 줄에 하나씩 적고, 폴더는 700 파일은 600. 넓혀 놓은 권한은 되돌린다', async (t) => {
  const s = open(t)
  s.log.record(entry())
  s.log.record(entry({ server: { name: '10.0.0.1' }, requester: 'user', risk: 'change', result: 'timeout', exit: undefined }))
  await s.log.idle()

  assert.deepEqual(s.lines(), [
    { v: 1, at: s.clock.now.toISOString(), server: { id: 'id-1', name: '맥미니' }, by: 'app', risk: 'read', label: '서버 정보 읽기', command: 'uname -a', result: 'ok', exit: 0, ms: 12 },
    { v: 1, at: s.clock.now.toISOString(), server: { name: '10.0.0.1' }, by: 'user', risk: 'change', label: '서버 정보 읽기', command: 'uname -a', result: 'timeout', ms: 12 }
  ])
  if (unixModes) assert.equal(mode(s.dir), 0o700)
  if (unixModes) assert.equal(mode(s.file()), 0o600)

  chmodSync(s.dir, 0o755)
  chmodSync(s.file(), 0o644)
  s.log.record(entry())
  assert.equal(await s.log.count(), 3)
  if (unixModes) assert.equal(mode(s.dir), 0o700)
  if (unixModes) assert.equal(mode(s.file()), 0o600)
})

test('동시에 여러 명령이 끝나도 줄이 섞이지 않고, 쓰다 만 줄에는 이어 붙이지 않는다', async (t) => {
  const s = open(t)
  mkdirSync(s.dir)
  writeFileSync(s.file(), '{"v":1,"at"')
  for (let i = 0; i < 200; i++) s.log.record(entry({ ms: i, command: 'x'.repeat(2000) }))
  assert.ok(s.log.busy)
  // 앱을 끌 때처럼 idle만 기다린다
  await s.log.idle()
  const written = readFileSync(s.file(), 'utf8').split('\n')
  assert.equal(written[0], '{"v":1,"at"')
  assert.deepEqual(written.slice(1, -1).map((line) => JSON.parse(line).ms), [...Array(200).keys()])
  assert.equal(written.at(-1), '')
})

test('링크는 따라가 쓰지도 지우지도 않는다. 알림은 한 번만', async (t) => {
  const s = open(t)
  const outside = join(tempDir(), 'outside')
  writeFileSync(outside, 'mine\n')
  mkdirSync(s.dir)
  symlinkSync(outside, s.file())
  symlinkSync(outside, s.file('2020-01-01'))
  linkSync(outside, s.file('2026-04-01'))

  s.log.record(entry())
  s.log.record(entry())
  await s.log.idle()
  s.clock.now = new Date(2026, 3, 1, 0, 1)
  s.log.record(entry())
  await s.log.idle()

  assert.equal(readFileSync(outside, 'utf8'), 'mine\n')
  assert.ok(existsSync(s.file('2020-01-01')))
  assert.equal(s.problems.length, 1)
  assert.equal(s.problems[0]!.title, '명령 기록을 남기지 못했어요')
  assert.equal(await s.log.count(), 0)
})

test('logs가 다른 폴더를 가리키는 링크면 그 안을 건드리지 않는다', async (t) => {
  const s = open(t)
  const other = tempDir()
  writeFileSync(join(other, 'commands-2020-01-01.jsonl'), 'mine\n')
  chmodSync(other, 0o755)
  symlinkSync(other, s.dir)
  s.log.start()
  s.log.record(entry())
  assert.equal(await s.log.count(), 0)
  assert.deepEqual(readdirSync(other), ['commands-2020-01-01.jsonl'])
  if (unixModes) assert.equal(mode(other), 0o755)
  assert.equal(s.problems.length, 1)
})

test('하루 상한을 넘으면 넘었다는 줄 하나로 끝난다. 다시 켜도 더 적지 않고, 다음 날은 적는다', async (t) => {
  const s = open(t, { maxDayBytes: 500 })
  for (let i = 0; i < 10; i++) s.log.record(entry())
  await s.log.idle()
  const written = s.lines()
  assert.equal(written.filter((line) => line.full).length, 1)
  assert.deepEqual(written.at(-1), { v: 1, full: true, at: s.clock.now.toISOString() })
  assert.equal(await s.log.count(), written.length - 1)

  const again = createCommandLog({ dir: s.dir, keepDays: () => 30, report: () => {}, now: () => s.clock.now, maxDayBytes: 500 })
  again.record(entry())
  await again.idle()
  assert.equal(s.lines().length, written.length)

  s.clock.now = new Date(2026, 3, 1, 0, 1)
  s.log.record(entry())
  assert.equal(await s.log.count(), written.length)
})

test('보관 기간이 지난 파일만 지운다. 날짜 경계, 다른 이름은 그대로, 설정을 줄이면 다음 정리 때', async (t) => {
  const s = open(t)
  mkdirSync(s.dir)
  // 3월 31일에서 30일 전은 3월 1일
  const names = [
    'commands-2026-02-28.jsonl',
    'commands-2026-03-01.jsonl',
    'commands-2026-03-30.jsonl',
    'commands-2027-01-01.jsonl',
    'commands-2026-02-30.jsonl',
    'commands-2020-01-01.jsonl.bak',
    'commands-2020-1-1.jsonl',
    'app-2020-01-01.jsonl'
  ]
  for (const name of names) writeFileSync(join(s.dir, name), '{}\n')
  mkdirSync(s.file('2020-01-01'))
  s.log.start()
  await s.log.idle()
  const left = (): string[] => readdirSync(s.dir).sort()
  const kept = [...names.filter((name) => name !== 'commands-2026-02-28.jsonl'), 'commands-2020-01-01.jsonl'].sort()
  assert.deepEqual(left(), kept)

  s.clock.keepDays = 1
  s.log.record(entry())
  await s.log.idle()
  assert.ok(existsSync(s.file('2026-03-01')))

  // 날짜가 바뀐 뒤 첫 기록
  s.clock.now = new Date(2026, 3, 1, 0, 0)
  s.log.record(entry())
  await s.log.idle()
  assert.ok(!existsSync(s.file('2026-03-01')))
  assert.ok(!existsSync(s.file('2026-03-30')))
  assert.ok(existsSync(s.file('2026-03-31')))
})

test('쓸 수 없어도 던지지 않고 한 번만 알린다', async (t) => {
  const file = join(tempDir(), 'file')
  writeFileSync(file, '')
  const s = open(t, { dir: join(file, 'logs') })
  s.log.start()
  s.log.record(entry())
  s.log.record(entry())
  assert.equal(await s.log.count(), 0)
  assert.equal(s.problems.length, 1)
})

test('확인과 자동 연결의 명령이 서버와 함께 기록되고, 비밀값과 출력은 담기지 않는다', async (t) => {
  const ssh = await server(t)
  const s = setup(t, [ssh.port])
  const draft = s.draft(ssh.port, { password: PASSWORD, name: ' ' }, password)

  // 추가 중인 서버는 id 없이 주소
  await s.checkDone(s.start(draft))
  const saved = await s.save(s.draft(ssh.port, { password: PASSWORD }))
  await s.checkDone(s.recheck(saved.id))

  assert.deepEqual(
    s.recorded.map((r) => [r.server, r.requester, r.risk, r.label, r.result, r.exit]),
    [
      [{ name: '127.0.0.1' }, 'app', 'read', '서버 정보 읽기', 'ok', 0],
      [{ id: saved.id, name: saved.name }, 'app', 'read', '서버 정보 읽기', 'ok', 0]
    ]
  )
  const all = JSON.stringify(s.recorded)
  assert.ok(!all.includes(PASSWORD) && !all.includes('practice-box'))
})

test('하루 상한을 넘어도 변경·위험 명령은 적는다. 상한 줄은 하나이고 건수에 넣지 않는다', async (t) => {
  const s = open(t, { maxDayBytes: 500 })
  for (let i = 0; i < 6; i++) s.log.record(entry())
  s.log.record(entry({ risk: 'change' }))
  s.log.record(entry({ risk: 'danger' }))
  s.log.record(entry())
  await s.log.idle()
  const again = createCommandLog({ dir: s.dir, keepDays: () => 30, report: () => {}, now: () => s.clock.now, maxDayBytes: 500 })
  again.record(entry())
  again.record(entry({ risk: 'danger' }))
  await again.idle()
  const written = s.lines()
  assert.equal(written.filter((line) => line.full).length, 1)
  assert.deepEqual(written.slice(-3).map((line) => line.risk), ['change', 'danger', 'danger'])
  assert.equal(await s.log.count(), written.length - 1)
})

test('기록에 넣는 서버 이름은 64자까지', async (t) => {
  const s = open(t)
  s.log.record(entry({ server: { name: '가'.repeat(4096) } }))
  await s.log.idle()
  assert.deepEqual(s.lines()[0]!.server, { name: '가'.repeat(64) })
})

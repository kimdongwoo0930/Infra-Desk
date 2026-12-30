// 많이 쓰는 프로그램: 글(가짜 /proc), 두 번의 차이, 묶기, 화면의 차례. 맥은 이 컴퓨터의 ps
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { processInfoScript, processListScript } from '../../src/main/commands/monitoring/linux/processes'
import { macProcessesScript } from '../../src/main/commands/monitoring/mac/processes'
import { processesAskMax, processRowsMax, programNameMaxChars } from '../../src/main/config/monitoring'
import { measure, programRows, toAsk, unseenShare, type Measured } from '../../src/main/monitoring/programs/group'
import { parseLinuxProcesses, parseMacProcesses, parseProcessInfo } from '../../src/main/monitoring/programs/parse'
import { ordered, programKey } from '../../src/renderer/src/lib/programOrder'
import { fakeProc } from '../helpers/fake-proc'

const posix = process.platform !== 'win32'
const shells = ['/bin/sh', '/bin/dash'].filter((path) => existsSync(path))
const sh = (script: string, shell = '/bin/sh'): string => execFileSync(shell, ['-c', script], { encoding: 'utf8', env: { LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, maxBuffer: 16 * 1024 * 1024 })
const framed = (...lines: string[]): string => ['@@infradesk:begin', ...lines, '@@infradesk:end', ''].join('\n')

/** stat의 3번째 칸부터: 상태, ..., utime(14) stime(15), starttime(22), vsize, rss(24) */
const stat = (pid: number, comm: string, utime: number, stime: number, start: number, rss: number): string =>
  `${pid} (${comm}) S 1 1 1 0 -1 4194304 0 0 0 0 ${utime} ${stime} 0 0 20 0 1 0 ${start} 1000000 ${rss} 18446744073709551615 0 0\n`

test('목록 글: 이름의 빈칸·괄호·줄바꿈에 속지 않는다. 실행 인자는 읽지 않는다', { skip: !posix }, () => {
  const proc = fakeProc({})
  writeFileSync(join(proc.dir, 'stat'), 'cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 1 1 1\n')
  const put = (pid: number, text: string): void => {
    mkdirSync(join(proc.dir, String(pid)), { recursive: true })
    writeFileSync(join(proc.dir, String(pid), 'stat'), text)
    writeFileSync(join(proc.dir, String(pid), 'cmdline'), 'tool\0--password=hunter2\0')
  }
  put(1, stat(1, 'systemd', 5, 5, 10, 100))
  put(20, stat(20, 'a) b (c', 30, 12, 200, 25))
  put(30, stat(30, 'x\ny) R 9', 1, 2, 300, 1))
  put(40, stat(40, 'tmux: server', 0, 0, 400, 7))
  for (const shell of shells) {
    const out = sh(processListScript(proc.dir).script, shell)
    assert.ok(!out.includes('hunter2'))
    const got = parseLinuxProcesses(out)!
    const page = Number(/^page (\d+)$/m.exec(out)?.[1] ?? 4096)
    assert.equal(got.total, 1000, shell)
    assert.equal(got.own, false)
    assert.deepEqual(
      got.processes.map((p) => [p.pid, p.name, p.ticks, p.start, p.memory / page]),
      [[1, 'systemd', 10, '10', 100], [20, 'a) b (c', 42, '200', 25], [30, 'x y) R 9', 3, '300', 1], [40, 'tmux: server', 0, '400', 7]],
      shell
    )
  }
})

test('계정과 유닛: 물은 pid만, 숫자만', { skip: !posix }, () => {
  const proc = fakeProc({})
  for (const [pid, uid] of [[20, 33], [30, 4242]] as const) {
    proc.process(pid, 'x', [], pid === 20 ? '0::/system.slice/discord-bot.service' : '0::/user.slice/session-1.scope')
    writeFileSync(join(proc.dir, String(pid), 'status'), `Name:\tx\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`)
  }
  const script = processInfoScript([20, 30, 999, -1, 1.5], proc.dir, proc.passwd).script
  assert.ok(script.includes('for pid in 20 30 999;'))
  for (const shell of shells)
    assert.deepEqual(parseProcessInfo(sh(script, shell)), new Map([[20, { user: 'www-data', unit: 'discord-bot' }], [30, { user: '4242' }]]), shell)
})

test('나쁜 이름과 많은 줄', () => {
  const got = parseLinuxProcesses(framed('cpu 1 1 1 1', `p 5 1 2 3 \u202eevil\u0007\u001b[31m ${'n'.repeat(200)}`, 'p x 1 2 3 a', 'p 6 1 2 3 ', ...Array.from({ length: 9000 }, (_, i) => `p ${i + 10} 1 1 1 w`)))!
  assert.ok(got.processes[0]!.name.length <= programNameMaxChars + 1 && !/[\u0000-\u001f\u202e]/.test(got.processes[0]!.name))
  assert.ok(got.processes.length <= 8000)
  assert.equal(parseLinuxProcesses('nothing'), undefined)
})

test('이름이 비어 보여도 표에서 빠지지 않는다. 상한을 넘으면 알린다', () => {
  const names = ['', '  ', '\u200b\u200b', '\u3164', '\u2800']
  const got = parseLinuxProcesses(framed('cpu 1 1 1 1', ...names.map((name, i) => `p ${i + 1} 1 1 1 ${name}`), 'more'))!
  assert.deepEqual(got.processes.map((p) => p.name), names.map((_, i) => `이름 없음 (pid ${i + 1})`))
  assert.equal(got.capped, true)
  assert.equal(parseLinuxProcesses(framed('cpu 1 1 1 1', ...Array.from({ length: 8001 }, (_, i) => `p ${i + 1} 1 1 1 w`)))!.capped, true)
  assert.equal(parseLinuxProcesses(framed('cpu 1 1 1 1', 'p 1 1 1 1 w'))!.capped, undefined)
  // 맥
  const mac = parseMacProcesses(framed('cores 2', '  7 me 10.0 100 \u200b', '  8 me 0.0 100 ', '  9 me 0.0 100'))!
  assert.deepEqual(mac.processes.map((p) => p.name), ['이름 없음 (pid 7)', '이름 없음 (pid 8)', '이름 없음 (pid 9)'])
})

test('앞의 읽기 뒤에 시작한 것은 쓴 틱이 모두 그사이의 것. 상한 때문에 못 본 옛것은 0', () => {
  const before = { own: false, total: 1000, busy: 100, uptime: 100, hz: 100, processes: [] }
  const now = { own: false, total: 1500, busy: 400, uptime: 105, hz: 100, processes: [process_(1, 'new', 200, 1, '10100'), process_(2, 'old', 9000, 1, '500')] }
  const measured = measure(now, before)
  assert.deepEqual(measured.map((p) => p.cpu), [40, 0])
  // 바쁜 몫 60% 가운데 표의 것 40%
  assert.equal(unseenShare(now, before, measured), 20)
  assert.equal(unseenShare({ ...now, busy: 340 }, before, measured), undefined)
  assert.equal(unseenShare({ ...now, own: true }, before, measured), undefined)
  assert.equal(unseenShare({ ...now, capped: true }, before, measured), undefined)
  assert.equal(unseenShare(now, undefined, measured), undefined)
})

const process_ = (pid: number, name: string, ticks: number, memory = 1, start = '1'): Measured => ({ pid, name, ticks, memory, start })

test('CPU는 두 번의 차이를 서버 전체의 시간으로 나눈다. 새로 생긴 것과 같은 pid의 다른 것은 0', () => {
  const before = { own: false, total: 1000, processes: [process_(1, 'a', 100), process_(2, 'b', 500)] }
  const now = { own: false, total: 1400, processes: [process_(1, 'a', 200), process_(2, 'b', 900, 1, '9'), process_(3, 'c', 50)] }
  assert.deepEqual(measure(now, before).map((p) => p.cpu), [25, 0, 0])
  assert.deepEqual(measure(now, undefined).map((p) => p.cpu), [undefined, undefined, undefined])
  // 맥은 ps가 준 것 그대로
  assert.deepEqual(measure({ own: false, processes: [{ ...process_(1, 'a', 0), cpu: 3 }] }, undefined)[0]!.cpu, 3)
})

test('같은 이름·유닛·계정은 합치고, 묻는 것은 많이 쓰는 이름부터 고르게', () => {
  const workers = Array.from({ length: 500 }, (_, i) => ({ ...process_(i + 10, 'nginx', 0, 10), cpu: 0.01 }))
  const bots = [{ ...process_(1, 'python3', 0, 5), cpu: 30 }, { ...process_(2, 'python3', 0, 7), cpu: 1 }]
  const asked = toAsk([...workers, ...bots])
  assert.equal(asked.length, processesAskMax)
  assert.ok(asked.some((p) => p.pid === 1) && asked.some((p) => p.pid === 2) && asked.some((p) => p.name === 'nginx'))
  const owners = new Map([[1, { user: 'me', unit: 'bot' }], [2, { user: 'me', unit: 'other' }]])
  const rows = programRows([...workers, ...bots], (p) => owners.get(p.pid) ?? (p.pid === 10 ? { user: 'www' } : undefined))
  // 묻지 않은 것은 남의 줄에 들어가지 않는다. 줄의 차례는 화면이 정한다
  const found = rows.map((r) => [r.name, r.unit, r.user, r.count, r.memory]).sort((a, b) => String(a.slice(0, 2)).localeCompare(String(b.slice(0, 2))))
  assert.deepEqual(found, [['nginx', undefined, undefined, 499, 4990], ['nginx', undefined, 'www', 1, 10], ['python3', 'bot', 'me', 1, 5], ['python3', 'other', 'me', 1, 7]].sort((a, b) => String(a.slice(0, 2)).localeCompare(String(b.slice(0, 2)))))
  const many = Array.from({ length: 100 }, (_, i) => ({ ...process_(i + 1, `p${i}`, 0, 1000 - i), cpu: i }))
  assert.equal(programRows(many, () => undefined).length, processRowsMax * 2)
})

test('화면의 차례: 고른 것이 큰 것부터. 붙들고 있으면 그대로 두고 새것은 뒤에', () => {
  const row = (name: string, cpu: number, memory: number) => ({ name, cpu, memory, count: 1 })
  const rows = [row('a', 1, 30), row('b', 9, 10), row('c', 5, 20)]
  assert.deepEqual(ordered(rows, 'cpu', null).map((r) => r.name), ['b', 'c', 'a'])
  assert.deepEqual(ordered(rows, 'memory', null).map((r) => r.name), ['a', 'c', 'b'])
  const held = ordered(rows, 'cpu', null).map(programKey)
  assert.deepEqual(ordered([row('d', 99, 1), row('a', 50, 30), row('b', 9, 10)], 'cpu', held).map((r) => r.name), ['b', 'a', 'd'])
})

test('이 Mac의 ps: 이 시험의 node가 계정과 함께 나온다', { skip: process.platform !== 'darwin' }, (t) => {
  const began = performance.now()
  const out = sh(macProcessesScript.script)
  t.diagnostic(`맥에서 한 번 ${(performance.now() - began).toFixed(0)}ms, ${out.length} byte`)
  const got = parseMacProcesses(out)!
  const mine = got.processes.find((p) => p.pid === process.pid)!
  assert.deepEqual([mine.name, mine.user! !== '', mine.memory > 1024 ** 2, mine.cpu! >= 0], ['node', true, true, true])
  assert.ok(got.processes.every((p) => p.cpu! <= 100))
})

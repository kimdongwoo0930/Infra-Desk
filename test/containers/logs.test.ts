// 로그: 글을 줄로 나누는 규칙, 그리고 연습용 sshd + 가짜 docker·sudo로 흐르고 멈추기, 남는 프로세스, 쏟아질 때, 잠금
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createLogStreams, type LogStreamDeps } from '../../src/main/containers/logStreams'
import { runCommand } from '../../src/main/commands/run'
import type { LogBatch, LogLine, LogRequest } from '../../src/shared/models/containers'
import { cleanLine, lineSplitter, overlapOf } from '../../src/shared/rules/logs'
import { alive, family, setup, skip } from './setup'
import { ID } from './samples'

const AT = '2027-01-01T10:00:00.000000001Z'
const at = (n: number): string => `2027-01-01T10:00:00.${String(n).padStart(9, '0')}Z`

test('줄 나누기: 조각난 글, \\r\\n, 끝에 남은 것, 너무 긴 줄', () => {
  const split = lineSplitter(10)
  assert.deepEqual(split.push('ab'), [])
  assert.deepEqual(split.push('c\r\nde\nf'), ['abc\r', 'de'])
  assert.equal(split.rest(), 'f')
  assert.equal(split.rest(), undefined)
  // 줄바꿈 없이 길어지면 잘라 내고 다음 줄바꿈까지 버린다
  const long = lineSplitter(10)
  const [first] = long.push('x'.repeat(200))
  assert.equal(first!.length, 104)
  assert.deepEqual(long.push('yyy\nz\n'), ['z'])
})

test('줄 거르기: 시각, 시각 없는 줄, \\r, ANSI, 안 보이는 글자, 탭, 긴 줄', () => {
  assert.deepEqual(cleanLine(`${AT} hello\r`, 100), { at: AT, text: 'hello' })
  assert.deepEqual(cleanLine('Error response from daemon: x', 100), { text: 'Error response from daemon: x' })
  assert.equal(cleanLine(`${AT} 10%\r20%\r99%`, 100).text, '99%')
  assert.equal(cleanLine(`${AT} \x1b[31;1mERROR\x1b[0m \x1b]0;title\x07done \x1b7x\x1b[2J`, 100).text, 'ERROR done x')
  assert.equal(cleanLine(`${AT} a\u0000b\u202ec\u200bd\u009be\tf`, 100).text, 'abcde    f')
  assert.deepEqual(cleanLine(`${AT} ${'가'.repeat(20)}`, 10), { at: AT, text: '가'.repeat(10), cut: true })
  assert.equal(cleanLine(`${AT} ${'a'.repeat(9)}😀😀`, 10).text, 'a'.repeat(9))
  assert.deepEqual(cleanLine(`${AT} `, 10), { at: AT, text: '' })
})

test('이어 받을 때 겹치는 줄은 한 번만: 같은 때의 같은 글은 가진 수만큼', () => {
  const held: LogLine[] = [{ at: at(1), text: 'a' }, { at: at(5), text: 'b' }, { at: at(5), text: 'b' }, { text: 'docker의 말' }]
  const seen = overlapOf(held)
  const got = [{ at: at(5), text: 'b' }, { at: at(5), text: 'b' }, { at: at(5), text: 'b' }, { at: at(5), text: 'c' }, { at: at(6), text: 'd' }, { at: at(5), text: 'b' }]
  assert.deepEqual(got.map(seen), [true, true, false, false, false, false])
  assert.equal(overlapOf([])({ at: AT, text: 'a' }), false)
  // 소수 자리가 짧게 와도 같은 때
  assert.equal(overlapOf([{ at: '2027-01-01T10:00:00.5Z', text: 'x' }])({ at: '2027-01-01T10:00:00.500000000Z', text: 'x' }), true)
})

type Setup = Parameters<typeof setup>[1]

async function streaming(t: TestContext, options: Setup = {}, deps: Partial<LogStreamDeps> = {}) {
  const made = await setup(t, { mode: 'nopasswd', ...options })
  made.docker.install()
  const batches: LogBatch[] = []
  const failures: number[] = []
  let ack = true
  const streams = createLogStreams({
    open: (_server, containerId, request, sink, wanted) => made.reader.logs({ ...request, id: containerId }, sink, wanted),
    lines: () => 500,
    send: (owner, batch) => {
      batches.push(batch)
      if (ack) setImmediate(() => streams.ack(owner, batch.key))
    },
    failed: (_server, exit) => void failures.push(exit),
    flushMs: 20,
    ...deps
  })
  t.after(() => streams.stopAll())
  const lines = (): LogLine[] => batches.flatMap((b) => b.lines)
  const until = async (ready: () => boolean, ms = 8000): Promise<void> => {
    const end = Date.now() + ms
    while (!ready()) {
      assert.ok(Date.now() < end, `기다리다 그만둠: ${JSON.stringify(batches).slice(0, 500)}`)
      await delay(20)
    }
  }
  const open = (request: Partial<LogRequest> = {}) => streams.open(1, 'a', ID(1), { key: 1, follow: true, ...request }, () => true)
  return { ...made, streams, batches, failures, lines, until, open, hold: () => (ack = false), release: () => (ack = true) }
}

/** 그 pid들과 그 아래가 모두 끝났다 */
async function gone(pids: number[]): Promise<void> {
  const end = Date.now() + 5000
  while (pids.some(alive)) {
    assert.ok(Date.now() < end, `서버에 남은 프로세스: ${pids.filter(alive)}`)
    await delay(50)
  }
}

for (const mode of ['user', 'root'] as const) {
  const options: Setup = mode === 'root' ? { mode: 'nopasswd' } : { mode: 'nopasswd' }
  const prepare = (made: Awaited<ReturnType<typeof streaming>>): void => {
    if (mode === 'root') made.docker.put('denied')
    made.docker.put('logs', `${at(1)} one\n${at(2)} ERROR two\n`)
  }

  test(`${mode}: 흐르고, 닫으면 서버에 남지 않는다`, { skip }, async (t) => {
    const s = await streaming(t, options)
    prepare(s)
    s.docker.put('logs-follow')
    assert.deepEqual(await s.open(), { state: 'ok' })
    await s.until(() => s.lines().length === 2)
    assert.deepEqual(s.lines(), [{ at: at(1), text: 'one' }, { at: at(2), text: 'ERROR two' }])
    const call = s.docker.calls().find((c) => c.includes(' logs '))!
    assert.match(call, new RegExp(`^${mode === 'root' ? '1' : 'user'}\\|.*logs --timestamps --tail 500 --follow ${ID(1)}$`))
    assert.equal(s.launched().length > 0, mode === 'root')
    const pids = s.docker.logPids().flatMap(family)
    assert.ok(pids.length >= 1 && pids.every(alive))
    s.streams.stop(1, 1)
    await gone([...pids, ...s.launched().slice(1)])
    assert.ok(!s.batches.some((b) => b.ended))
    // 로그의 글은 어떤 기록에도 없다
    assert.ok(!JSON.stringify(s.logged).includes('ERROR two'))
  })

  test(`${mode}: 컨테이너가 멈추면 끝을 알리고, --since를 넘긴다`, { skip }, async (t) => {
    const s = await streaming(t, options)
    prepare(s)
    await s.open({ since: at(1) })
    await s.until(() => s.batches.some((b) => b.ended))
    assert.equal(s.batches.at(-1)!.ended, 'stopped')
    assert.equal(s.batches.at(-1)!.exit, 0)
    assert.equal(s.lines().length, 2)
    assert.match(s.docker.calls().find((c) => c.includes(' logs '))!, new RegExp(`--tail 5000 --follow --since ${at(1).replace('.', '\\.')} `))
    assert.deepEqual(s.failures, [])
  })
}

test('docker가 못 읽는다고 하면 시각 없는 줄로 오고 종료 코드를 적는다', { skip }, async (t) => {
  const s = await streaming(t)
  s.docker.put('logs-err', 'Error response from daemon: configured logging driver does not support reading\n')
  s.docker.put('logs-rc')
  await s.open()
  await s.until(() => s.batches.some((b) => b.ended))
  assert.deepEqual(s.lines(), [{ text: 'Error response from daemon: configured logging driver does not support reading' }])
  assert.equal(s.batches.at(-1)!.exit, 1)
  assert.deepEqual(s.failures, [1])
  assert.ok(!JSON.stringify(s.logged).includes('logging driver'))
})

test('연결이 끊기면 lost, 잠그면 root의 글도 끝난다', { skip }, async (t) => {
  const s = await streaming(t)
  s.docker.put('denied')
  s.docker.put('logs-follow')
  s.docker.put('logs', `${at(1)} one\n`)
  await s.open()
  await s.until(() => s.lines().length === 1)
  const pids = [...s.docker.logPids().flatMap(family), ...s.launched()]
  s.admin.forgetAll()
  await s.until(() => s.batches.some((b) => b.ended))
  assert.equal(s.batches.at(-1)!.ended, 'lost')
  await gone(pids)

  await s.open({ key: 2 })
  await s.until(() => s.batches.some((b) => b.key === 2 && b.lines.length > 0))
  const again = [...s.docker.logPids().flatMap(family), ...s.launched()]
  s.reader.close('연결이 바뀜')
  await s.until(() => s.batches.some((b) => b.key === 2 && b.ended === 'lost'))
  await gone(again)
})

test('비밀번호를 모르면 로그를 열려고 sudo를 띄우지 않는다', { skip }, async (t) => {
  const s = await streaming(t, { mode: 'password' })
  s.docker.put('denied')
  assert.deepEqual(await s.open(), { state: 'denied', sudo: 'password' })
  assert.equal(s.launched().length, 0)
  assert.deepEqual(s.docker.logPids(), [])
})

/** 시각을 붙인 줄을 쉬지 않고 쓴다 */
const FLOOD = `$| = 0; my $n = 0; my $pad = "x" x 60;
while (1) { $n++; printf "2027-01-01T10:%02d:%02d.%09dZ line %d %s\\n", int($n / 60000000) % 60, int($n / 1000000) % 60, $n % 1000000, $n, $pad or exit }
`

for (const mode of ['user', 'root'] as const) {
  test(`${mode}: 쏟아질 때 덜어 내고 몇 줄인지 알린다. 같은 연결의 읽기가 느려지지 않고, 닫으면 남지 않는다`, { skip, timeout: 40_000 }, async (t) => {
    const s = await streaming(t)
    if (mode === 'root') s.docker.put('denied')
    s.docker.put('flood', FLOOD)
    const ping = async (): Promise<number> => {
      const began = performance.now()
      const ran = await runCommand({ connection: s.connection, server: { id: 'a', name: 'p' }, log: { record: () => {} } }, { label: 'p', text: 'true', requester: 'app', risk: 'read' }, { signal: AbortSignal.timeout(10_000) })
      assert.ok(ran.ok)
      return performance.now() - began
    }
    await s.open()
    await s.until(() => s.lines().some((l) => l.skipped), 10_000)
    const times: number[] = []
    for (let i = 0; i < 10; i++) {
      times.push(await ping())
      await delay(150)
    }
    const skipped = s.lines().reduce((sum, l) => sum + (l.skipped ?? 0), 0)
    const got = s.lines().filter((l) => l.at).length
    const bytes = s.lines().reduce((sum, l) => sum + (l.at ? l.at.length + l.text.length + 2 : 0), 0)
    t.diagnostic(`받은 줄 ${got}, 건너뛴 줄 ${skipped}, 받은 글 ${Math.round(bytes / 1000)}KB, 곁의 명령 ${times.map(Math.round).join(' ')}ms`)
    assert.ok(skipped > got, '쏟아진 것은 대부분 버린다')
    assert.ok(Math.max(...times) < 1500)
    assert.ok(s.batches.every((b) => b.lines.length <= 1000))
    const pids = [...s.docker.logPids().flatMap(family), ...s.launched().slice(1)]
    s.streams.stop(1)
    await gone(pids)
  })
}

test('화면이 받았다고 하지 않으면 더 보내지 않고, 밀린 것은 오래된 것부터 버린다', { skip }, async (t) => {
  const s = await streaming(t, {}, { keep: 1200 })
  s.docker.put('logs', Array.from({ length: 5000 }, (_, i) => `${at(i + 1)} ${i + 1}`).join('\n') + '\n')
  s.hold()
  await s.open()
  await delay(1500)
  assert.equal(s.batches.length, 2)
  s.release()
  s.streams.ack(1, 1)
  s.streams.ack(1, 1)
  await s.until(() => s.batches.some((b) => b.ended))
  const lines = s.lines()
  assert.equal(lines.at(-1)!.text, '5000')
  assert.ok(lines.filter((l) => l.at).length + lines.reduce((n, l) => n + (l.skipped ?? 0), 0) === 5000)
})


test('한 줄도 못 받고 서버 쪽에서 끊기면 점점 길게 쉬고, [다시 확인]은 푼다', async () => {
  let now = 0
  let opens = 0
  let line = ''
  const streams = createLogStreams({
    open: async (_server, _id, _request, sink) => {
      opens++
      setImmediate(() => {
        if (line) sink.data(Buffer.from(`@@infradesk:begin\n${line}\n`))
        sink.closed(true)
      })
      return { state: 'ok', channel: { pause: () => {}, resume: () => {} } as never, close: () => {} }
    },
    lines: () => 100,
    send: () => {},
    failed: () => {},
    now: () => now
  })
  const open = async (): Promise<string> => {
    const got = await streams.open(1, 'a', 'x'.repeat(64), { key: 1, follow: true }, () => true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    return got.state
  }
  // 한 번은 바로, 두 번째부터 1분, 2분
  assert.deepEqual([await open(), await open(), await open()], ['ok', 'ok', 'failed'])
  now = 60_000
  assert.deepEqual([await open(), await open()], ['ok', 'failed'])
  now += 60_000
  assert.equal(await open(), 'failed')
  streams.retry('a')
  assert.equal(await open(), 'ok')
  assert.equal(opens, 4)
  // 줄이 오면 잊는다
  line = '2027-01-01T00:00:00Z a'
  await open()
  line = ''
  assert.deepEqual([await open(), await open()], ['ok', 'ok'])
  streams.stopAll()
})

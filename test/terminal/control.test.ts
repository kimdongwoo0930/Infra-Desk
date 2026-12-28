// 제어 모드 해석기와 tmux 명령: 가짜 글로
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { endCommand, endedSessions, newPcId, newSessionName, openCommand, parseProbe, PC_ID, SESSION_NAME, TMUX_PROBE } from '../../src/main/commands/terminal/tmux'
import { createControlParser, unescapeOutput, type ControlLimits } from '../../src/main/ssh/terminal/control'

function parse(limits?: ControlLimits) {
  const seen: string[] = []
  const parser = createControlParser(
    {
      reply: ({ ok, lines }) => seen.push(`${ok ? 'ok' : 'error'} ${lines.join('|')}`),
      output: (pane, data) => seen.push(`${pane} ${unescapeOutput(data).toString('hex')}`),
      attached: () => seen.push('attached'),
      overflow: () => seen.push('overflow')
    },
    limits
  )
  return { seen, parser }
}

const hex = (text: string): string => Buffer.from(text).toString('hex')

const SAMPLE = Buffer.concat([
  Buffer.from('%begin 1 10 0\n%end 1 10 0\n%sessions-changed\n%session-changed $0 idr\n'),
  Buffer.from('%output %0 한글 a\\015\\012\\134012 \\033[0m\n'),
  // 답 안의 가짜 끝과 가짜 출력
  Buffer.from('%begin 2 11 1\n%end 2 99 1\n%error 9 11 1\n%output %0 fake\n%end 2 11 1\n'),
  Buffer.from('%begin 3 12 1\nbad\n%error 3 12 1\n%unknown-news %0 x\n%output %7 other\n\n%exit\n')
])

const WANTED = [
  'attached',
  `%0 ${hex('한글 a\r\n\\012 \x1b[0m')}`,
  'ok %end 2 99 1|%error 9 11 1|%output %0 fake',
  'error bad',
  `%7 ${hex('other')}`
]

test('어디서 잘려 와도 같게 읽는다. 답 안의 가짜 %end에 속지 않고 한글의 바이트가 그대로다', () => {
  for (let cut = 0; cut <= SAMPLE.length; cut++) {
    const { seen, parser } = parse()
    parser.push(SAMPLE.subarray(0, cut))
    parser.push(SAMPLE.subarray(cut))
    assert.deepEqual(seen, WANTED, `${cut}`)
  }
  const { seen, parser } = parse()
  for (let at = 0; at < SAMPLE.length; at++) parser.push(SAMPLE.subarray(at, at + 1))
  assert.deepEqual(seen, WANTED)
})

test('받은 조각을 고쳐 써도 들고 있던 줄은 그대로다', () => {
  const { seen, parser } = parse()
  const first = Buffer.from('%begin 1 1 1\nkeep\n%output')
  parser.push(first)
  first.fill(0)
  parser.push(Buffer.from('\n%end 1 1 1\n'))
  assert.deepEqual(seen, ['ok keep|%output'])
})

test('답의 끝이 마지막 줄에 붙어 와도 닫는다 (3.0a의 이어진 줄)', () => {
  const { seen, parser } = parse({ gluedEnd: true })
  parser.push(Buffer.from('%begin 1 1 1\none\ntwo%end 1 1 1\n%begin 2 2 1\nbad%error 2 2 1\n%begin 3 3 1\nkeep %end 9 9 1\n%end 3 3 1\n'))
  assert.deepEqual(seen, ['ok one|two', 'error bad', 'ok keep %end 9 9 1'])

  const long = parse({ lineMaxBytes: 16, gluedEnd: true })
  for (const piece of ['%begin 1 1 1\n', 'x'.repeat(40), '%end 1 ', '1 1\n', '%begin 2 2 1\nok\n%end 2 2 1\n']) long.parser.push(Buffer.from(piece))
  assert.deepEqual(long.seen, ['ok ', 'ok ok'])
})

test('3.2부터는 줄 전체가 같아야 답의 끝이다', () => {
  const { seen, parser } = parse()
  parser.push(Buffer.from('%begin 1 1 1\ntwo%end 1 1 1\n    %error 1 1 1\n%end 1 1 1\n'))
  assert.deepEqual(seen, ['ok two%end 1 1 1|    %error 1 1 1'])
})

test('1byte씩 와서 여러 번 합쳐진 긴 줄도 그대로다', () => {
  const { seen, parser } = parse()
  const text = 'abcdefghij'.repeat(500)
  for (const byte of Buffer.from(`%output %0 ${text}\n%output %0 z\n`)) parser.push(Buffer.from([byte]))
  assert.deepEqual(seen, [`%0 ${hex(text)}`, `%0 ${hex('z')}`])
})

test('답 밖의 줄이 상한을 넘으면 알리고 더 읽지 않는다', () => {
  const long = parse({ lineMaxBytes: 16 })
  long.parser.push(Buffer.from('%output %0 aaaa\n%output %0 '))
  long.parser.push(Buffer.from('b'.repeat(20)))
  long.parser.push(Buffer.from('\n%output %0 c\n'))
  assert.deepEqual(long.seen, [`%0 ${hex('aaaa')}`, 'overflow'])

  const whole = parse({ lineMaxBytes: 16 })
  whole.parser.push(Buffer.from(`%output %0 ${'b'.repeat(20)}\n`))
  assert.deepEqual(whole.seen, ['overflow'])
})

test('답이나 답 안의 줄이 상한을 넘으면 그 답만 버리고 다음 것은 읽는다', () => {
  for (const body of ['line\n'.repeat(30), `a\n${'b'.repeat(200)}\nc\n`, `%end 9 9 1 ${'x'.repeat(200)}\n`]) {
    const text = Buffer.from(`%begin 1 1 1\n${body}%end 1 1 1\n%begin 2 2 1\nok\n%end 2 2 1\n%output %0 z\n`)
    for (const step of [1, 7, text.length]) {
      const seen: string[] = []
      const parser = createControlParser(
        {
          reply: ({ ok, lines, over }) => seen.push(`${ok} ${lines.join('|')} ${over === true}`),
          output: (pane) => seen.push(pane),
          attached: () => {},
          overflow: () => seen.push('overflow')
        },
        { lineMaxBytes: 64, replyMaxBytes: 100 }
      )
      for (let at = 0; at < text.length; at += step) parser.push(text.subarray(at, at + step))
      assert.deepEqual(seen, ['true  true', 'true ok false', '%0'], `${step} ${body.slice(0, 10)}`)
    }
  }
})

test('버리는 답이라도 끝없이 오면 그만 읽는다', () => {
  for (const chunk of ['line\n', 'b'.repeat(50)]) {
    const big = parse({ lineMaxBytes: 16, replyMaxBytes: 100, drainMaxBytes: 1000 })
    big.parser.push(Buffer.from('%begin 1 1 1\n'))
    for (let i = 0; i < 300; i++) big.parser.push(Buffer.from(chunk))
    assert.deepEqual(big.seen, ['overflow'])
  }
})

test('tmux 판 읽기', () => {
  const probe = (tmux?: string, kernel = 'Linux') => parseProbe(`motd\n@@infradesk:begin\nkernel=${kernel}\n${tmux === undefined ? '' : `tmux=${tmux}\n`}@@infradesk:end\n`)
  assert.deepEqual(probe(), { ok: false, why: 'missing', install: { ok: false, why: 'manager' } })
  for (const old of ['tmux 2.7', 'tmux 2.9a', '', 'tmux master', 'tmux openbsd-7.4']) assert.deepEqual(probe(old), { ok: false, why: 'old' }, old)
  for (const version of ['tmux 3.0', 'tmux 3.0a', 'tmux 3.1c']) assert.deepEqual(probe(version), { ok: true, os: 'linux', pausable: false }, version)
  for (const version of ['tmux 3.2a', 'tmux 3.5a', 'tmux next-3.6', 'tmux 3.3-rc2', 'tmux 4.0']) assert.deepEqual(probe(version), { ok: true, os: 'linux', pausable: true }, version)
  assert.deepEqual(probe('tmux 3.8', 'Darwin'), { ok: true, os: 'mac', pausable: true })
  assert.equal(parseProbe('nothing'), undefined)
})

test('명령에는 모양이 맞는 이름과 크기만 들어간다', () => {
  const name = newSessionName()
  assert.match(name, SESSION_NAME)
  assert.match(newPcId(), PC_ID)
  for (const bad of ['idr_x', `${name}; reboot`, `${name}\n`, '']) {
    assert.throws(() => openCommand('linux', bad, 80, 24))
    assert.throws(() => endCommand([bad], 'app'))
  }
  for (const size of [0, 1.5, Number.NaN, 100_000]) assert.throws(() => openCommand('linux', name, size, 24))
  assert.deepEqual(endedSessions(`@@infradesk:begin\nb\n@@infradesk:end\n`, ['a', 'b']), ['a'])
  assert.deepEqual(endedSessions('@@infradesk:begin\n', ['a']), [])
})

// 서버의 로그인 셸이 명령 줄을 먼저 읽는다
for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh', '/bin/csh', '/usr/bin/fish', '/opt/homebrew/bin/fish']) {
  test(`${shell}가 읽어도 /bin/sh에 같은 글이 간다`, { skip: !existsSync(shell) && '이 컴퓨터에 없는 셸' }, () => {
    const name = newSessionName()
    for (const { text } of [TMUX_PROBE, openCommand('linux', name, 80, 24), openCommand('mac', name, 80, 24), endCommand([name], 'app')]) {
      const script = text.slice("/bin/sh -c '".length, -1)
      // sh 대신 받은 인자를 그대로 찍는다
      assert.equal(execFileSync(shell, ['-c', text.replace('/bin/sh -c', 'printf %s')], { env: { HOME: '/nonexistent' } }).toString(), script)
    }
  })
}

test('닫히지 않는 답은 시간이 지나면 넘친 것으로 끝낸다. 닫힌 답과 닫힌 파서는 그러지 않는다', async () => {
  const cases = [
    ['열린 채', '%begin 1 1 1\nx\n', false, 'overflow'],
    ['우리 것이 아닌 답', '%begin 1 1 0\n', false, 'overflow'],
    ['닫힘', '%begin 1 1 1\n%end 1 1 1\n', false, 'ok '],
    ['채널이 닫힘', '%begin 1 1 1\n', true, '']
  ] as const
  for (const [label, text, close, seen] of cases) {
    const got = parse({ replyMaxMs: 30 })
    got.parser.push(Buffer.from(text))
    if (close) got.parser.close()
    await sleep(80)
    assert.equal(got.seen.join(), seen, label)
  }
})

// 예시 모드의 연습용 셸
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mockShell } from '../../src/renderer/src/mocks/terminal/shell'
import type { TerminalEnd } from '../../src/shared/models/terminal'

function open() {
  const shell = mockShell()
  let out = ''
  const ends: TerminalEnd[] = []
  void shell.open({ cols: 80, rows: 24 }, { data: (data) => (out += data), end: (end) => ends.push(end) })
  out = ''
  return { shell, ends, out: () => out.replace(/\x1b\[[0-9;]*m/g, ''), clear: () => (out = '') }
}

test('친 글자를 돌려주고, 백스페이스는 한글이면 2칸을 지운다', () => {
  const { shell, out, clear } = open()
  void shell.send('a가')
  assert.equal(out(), 'a가')
  clear()
  void shell.send('\x7f')
  void shell.send('\x7f')
  void shell.send('\x7f')
  assert.equal(out(), '\b\b  \b\b\b \b')
})

test('Enter는 새 줄과 프롬프트, Ctrl+C는 ^C, 방향키는 무시한다', () => {
  const { shell, out, clear } = open()
  void shell.send('\x1b[D\r')
  assert.equal(out(), '\r\nme@practice:~$ ')
  clear()
  void shell.send('한\x03')
  assert.equal(out(), '한^C\r\nme@practice:~$ ')
})

test('보낸 조각을 그대로 모아 준다', () => {
  const { shell } = open()
  let pieces: string[] = []
  shell.onSent((all) => (pieces = all))
  void shell.send('알')
  void shell.send('겠습')
  assert.deepEqual(pieces, ['알', '겠습'])
})

for (const [command, reason] of [['exit', 'exit'], ['drop', 'lost']] as const) {
  test(`${command}를 치면 ${reason}로 끝나고 뒤에는 받지 않는다`, async () => {
    const { shell, ends, out, clear } = open()
    void shell.send(command)
    clear()
    void shell.send('\r')
    assert.deepEqual(ends.map((e) => e.reason), [reason])
    assert.equal(out(), '\r\n')
    assert.equal(await shell.send('a'), false)
  })
}

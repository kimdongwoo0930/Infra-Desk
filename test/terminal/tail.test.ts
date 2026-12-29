// [터미널에서 tail -f]: 새 셸이 받을 때 명령을 한 번 넣고 실행하지 않는다
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { tailCommand } from '../../src/main/commands/terminal/common/tail'
import { createTyping } from '../../src/main/ssh/terminal/typing'
import { createTerminalHandlers } from '../../src/main/ipc/terminalHandlers'
import { runsWhenTyped } from '../../src/shared/rules/path'
import { tempDir } from '../helpers/temp'
import { OWNER, screen } from '../helpers/terminal'
import { draw, noTmux, tmuxServer, until } from '../helpers/tmux'

const skip = process.platform === 'win32'

test('명령은 경로를 셸의 글자로 옮기고, 관리자 것은 sudo를 붙인다', () => {
  assert.equal(tailCommand("/var/log/it's $(x).log", false), "tail -f '/var/log/it'\\''s $(x).log'")
  assert.equal(tailCommand('/a', true), "sudo tail -f '/a'")
  for (const bad of ['/a\nb', '/a\rb', '/a\tb', '/a\x1bb', '/a\x7fb', '/a\u2028b']) assert.ok(runsWhenTyped(bad), JSON.stringify(bad))
  assert.ok(!runsWhenTyped("/한글 it's.log"))
})

test('화면이 준 경로에 줄바꿈이나 제어 문자가 있으면 넣지 않는다', () => {
  const typed: string[] = []
  const terminals = { create: () => ({ id: 'n', user: 'u', host: 'h' }), typeWhenOpen: (_o: number, _i: string, command: string) => void typed.push(command) }
  const create = (tail: unknown) => createTerminalHandlers(terminals as never, OWNER).create('server', 80, 24, { tab: 1, tail })
  for (const tail of [{ path: '/a\nrm -rf x', admin: false }, { path: 'relative', admin: false }, { path: 5 }, 'x', undefined]) assert.ok(create(tail))
  assert.deepEqual(typed, [])
  create({ path: '/var/log/a.log', admin: 'yes' })
  create({ path: '/var/log/a.log', admin: true })
  assert.deepEqual(typed, ["tail -f '/var/log/a.log'", "sudo tail -f '/var/log/a.log'"])
})

test('줄 편집을 켰다고 알리면 바로, 아니면 조용해진 뒤에, 아무것도 없으면 끝에 한 번 넣는다', async () => {
  const limits = { readyQuietMs: 20, quietMs: 200, maxMs: 600 }
  const run = async (chunks: string[], wait: number): Promise<number> => {
    let typed = 0
    const typing = createTyping(() => typed++, limits)
    for (const chunk of chunks) typing.saw(Buffer.from(chunk))
    await sleep(wait)
    const got = typed
    await sleep(700)
    assert.ok(typed <= 1, String(typed))
    typing.stop()
    return got
  }
  assert.equal(await run(['motd\r\n', '$ \x1b[?20', '04h'], 100), 1)
  assert.equal(await run(['motd\r\n'], 100), 0)
  assert.equal(await run(['motd\r\n'], 350), 1)
  // 화면을 다루는 글만 온 것은 아직이다
  assert.equal(await run(['\x1b[H\x1b[2J\x1b]0;t\x07\r\n'], 350), 0)
  assert.equal(await run([], 750), 1)
  let typed = 0
  createTyping(() => typed++, limits).stop()
  await sleep(700)
  assert.equal(typed, 0)
})

for (const shell of ['/bin/bash', '/bin/zsh']) {
  for (const tmux of [false, true]) {
    test(`새 ${tmux ? 'tmux ' : ''}탭에 명령이 한 번만 보이고 실행되지 않는다: ${shell}`, { skip: skip || (tmux && noTmux), timeout: 40_000 }, async (t) => {
      const file = join(tempDir(), 'app.log')
      writeFileSync(file, 'MUST-NOT-SHOW\n')
      const ssh = await tmuxServer(t, { shell })
      const s = screen(t, [ssh.port], { tmux: () => tmux, settleMs: 100, typing: { readyQuietMs: 200, quietMs: 1500, maxMs: 10_000 } })
      const server = await s.add(ssh.port)
      const info = s.terminals.create(OWNER, server.id, 200, 24, undefined, 1)!
      const command = tailCommand(file, false)
      s.terminals.typeWhenOpen(OWNER, info.id, command, 'tail -f 명령 입력')
      assert.ok((await s.terminals.start(OWNER, info.id)).ok)
      const typed = () => s.recorded.filter((entry) => entry.label === 'tail -f 명령 입력')
      await until(() => typed().length === 1, '넣음', 15_000)
      await sleep(1000)
      const { text } = await draw(s.received.get(info.id) ?? [], 200)
      assert.equal(text.split('tail -f').length, 2, text)
      assert.ok(!text.includes('MUST-NOT-SHOW'), text)
      assert.deepEqual(typed().map((entry) => [entry.requester, entry.risk, entry.command]), [['user', 'read', command]])
      // Enter를 누르면 돈다
      s.terminals.write(OWNER, info.id, '\r')
      await s.shows(info.id, 'MUST-NOT-SHOW')
      s.terminals.write(OWNER, info.id, '\x03')
    })
  }
}

// 컨테이너 셸 탭: 화면의 탭으로 적지 않고, 기록에는 열었다는 것과 결과만. 열지 못하면 까닭을 알린다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ContainerShells, ContainerShellOpened } from '../../src/main/containers/shells'
import { OWNER, screen, shellServer } from '../helpers/terminal'

const ID = 'a'.repeat(64)

test('컨테이너 셸은 tmux를 쓰지 않고 탭을 적지 않는다', async (t) => {
  const ssh = await shellServer(t)
  let next: ContainerShellOpened | undefined
  const boxes: ContainerShells = {
    name: () => 'redis',
    async open(_server, connection, _id, size) {
      if (next) return next
      // 컨테이너의 셸 대신 연습용 서버의 셸
      const channel = await connection.shell({ term: 'xterm', ...size })
      channel.pause()
      return { channel }
    }
  }
  const s = screen(t, [ssh.port], { boxes, tmux: () => true })
  const server = await s.add(ssh.port)
  const make = () => s.terminals.create(OWNER, server.id, 80, 24, undefined, 1, false, ID)!.id
  const id = make()
  assert.deepEqual(await s.terminals.start(OWNER, id), { ok: true, mode: { kind: 'box' } })
  s.terminals.write(OWNER, id, 'x')
  await s.data.terminal.idle()
  assert.deepEqual(s.data.terminal.tabs(server.id), [])
  assert.deepEqual(s.recorded.filter((entry) => entry.label.includes('셸')).map((entry) => [entry.label, entry.command, entry.result]), [['컨테이너 셸 열기: redis', '(셸)', 'ok']])
  s.terminals.close(OWNER, id)

  for (const [problem, want] of [
    ['password', { ok: false, reason: 'password' }],
    ['gone', { ok: false, reason: 'box', message: '지금은 없는 컨테이너예요', gone: true }],
    ['stopped', { ok: false, reason: 'box', message: '꺼져 있는 컨테이너예요' }]
  ] as const) {
    next = { problem }
    assert.deepEqual(await s.terminals.start(OWNER, make()), want)
  }
})

// 닫은 탭과 새 탭이 같은 번호일 때: 앞 탭의 늦은 처리가 새 탭의 기록과 세션을 건드리지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OWNER, screen, shellServer } from '../helpers/terminal'
import { tmuxServer, tmuxVersion, until } from '../helpers/tmux'

const skip = { skip: tmuxVersion ? false : 'tmux가 없어요' }

test('여는 중에 닫은 일반 셸의 늦은 답은 같은 번호의 새 탭 기록을 지우지 않는다', async (t) => {
  const ssh = await shellServer(t, { delayMs: 300 })
  const s = screen(t, [ssh.port])
  const server = await s.add(ssh.port)
  const make = () => s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!.id
  const old = make()
  const first = s.terminals.start(OWNER, old)
  await until(() => ssh.sockets.size > 0, '연결')
  const fresh = make()
  // 새 탭을 만든 뒤에야 닫기가 온다
  s.terminals.close(OWNER, old)
  assert.ok((await s.terminals.start(OWNER, fresh)).ok)
  assert.deepEqual(await first, { ok: false, reason: 'cancelled' })
  await s.data.terminal.idle()
  assert.deepEqual(s.data.terminal.tabs(server.id), [{ no: 1 }])
})

test('tmux를 여는 중에 닫고 같은 번호로 열면, 새 탭의 기록과 세션이 남고 앞의 세션만 끝난다', skip, async (t) => {
  let slow = true
  const ssh = await tmuxServer(t, {
    rewrite: (command) => {
      if (!slow || !command.includes('new-session -A')) return command
      slow = false
      return `sleep 1; ${command}`
    }
  })
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100 })
  const server = await s.add(ssh.port)
  const make = () => s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!.id
  const old = make()
  const first = s.terminals.start(OWNER, old)
  await until(() => !slow, '앞 탭의 여는 명령')
  // 새 탭을 만든 뒤에 닫는다. 마지막 탭이면 연결까지 닫혀 앞의 것이 늦게 열리지 않는다
  const fresh = make()
  s.terminals.close(OWNER, old)
  assert.ok((await s.terminals.start(OWNER, fresh)).ok)
  const record = () => s.data.terminal.tabs(server.id)
  const kept = record()[0]!.session!
  assert.ok(kept)
  assert.deepEqual(await first, { ok: false, reason: 'cancelled' })
  await until(() => ssh.sessions().join() === kept && s.data.terminal.pendingEnds(server.id).length === 0, '앞의 세션만 끝남', 10_000)
  assert.deepEqual(record(), [{ no: 1, session: kept }])
  // 앞의 세션도 만들어졌다가 끝난 것이다
  // 끝내라고 보낸 것은 모두 앞의 세션이다
  const kills = ssh.commands.filter((command) => command.includes('kill-session'))
  assert.ok(kills.length > 0 && kills.every((command) => !command.includes(kept)), kills.join('\n'))
})

test('앞 탭의 세션을 끝내는 중에 같은 번호로 열면 새 세션은 남는다', skip, async (t) => {
  const ssh = await tmuxServer(t)
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 300 })
  const server = await s.add(ssh.port)
  async function tab() {
    const { id } = s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!
    assert.ok((await s.terminals.start(OWNER, id)).ok)
    await s.shows(id, 'P> ')
    return id
  }
  const old = await tab()
  const ended = s.data.terminal.tabs(server.id)[0]!.session!
  s.terminals.close(OWNER, old)
  // 끝난 것은 settleMs 뒤에야 확인된다
  assert.deepEqual(s.data.terminal.pendingEnds(server.id), [ended])
  const fresh = await tab()
  const kept = s.data.terminal.tabs(server.id)[0]!.session!
  assert.notEqual(kept, ended)
  await until(() => s.data.terminal.pendingEnds(server.id).length === 0 && ssh.sessions().join() === kept, '앞의 세션만 끝남', 10_000)
  assert.deepEqual(s.data.terminal.tabs(server.id), [{ no: 1, session: kept }])
  assert.equal(s.terminals.write(OWNER, fresh, 'echo AL""IVE\r'), true)
  await s.shows(fresh, 'ALIVE')
})

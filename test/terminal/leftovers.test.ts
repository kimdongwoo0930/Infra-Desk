// 남은 세션 정리: 고르는 규칙(가짜 글)과, 진짜 tmux·조회 연결로 처음부터 끝까지
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { cleanupCommand, LEFTOVER_LIST, newPcId, newSessionName, parseLeftovers, sortLeftovers, type Leftovers, type Pane } from '../../src/main/commands/terminal/tmux'
import { createTerminalHandlers } from '../../src/main/ipc/terminalHandlers'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import { createPool } from '../../src/main/ssh/pool/pool'
import { createLeftovers } from '../../src/main/ssh/terminal/leftovers'
import type { Terminals } from '../../src/main/ssh/terminal/terminals'
import type { LeftoverNotice } from '../../src/shared/models/terminal'
import { OWNER, screen, type ScreenOptions } from '../helpers/terminal'
import { noTmux, tmuxServer, tmuxVersion, until } from '../helpers/tmux'

const PC = newPcId()
const limits = { panes: 100, processes: 100 }
const answer = (lines: string[], processes: string[] = ['100 1 /bin/bash'], rc = 0): string =>
  ['motd', '@@infradesk:begin', 'now=100000', ...lines, `rc=${rc}`, '@@infradesk:processes', ...processes, '@@infradesk:end', ''].join('\n')

function pane(over: Partial<Pane> = {}): Pane {
  return { session: newSessionName(), attached: false, activity: 1000, pid: 100, mark: `v1 pc=${PC}`, command: 'bash', ...over }
}

const sort = (found: Leftovers, held: (session: string) => boolean = () => false) => sortLeftovers(found, { pc: PC, held, quietSec: 3600, nameMax: 8 })
const shell = { pid: 100, ppid: 1, name: 'bash' }

test('조용한 셸만 끝내고, 돌고 있는 것은 알린다', () => {
  const quiet = pane()
  const busy = pane({ pid: 101, command: 'python3', activity: 2000 })
  const behind = pane({ pid: 102, command: '-zsh' })
  const found: Leftovers = { now: 100_000, panes: [quiet, busy, behind], processes: [shell, { pid: 101, ppid: 1, name: 'python3' }, { pid: 102, ppid: 1, name: 'zsh' }, { pid: 200, ppid: 102, name: '/usr/bin/sle\x1b[2Jep' }] }
  assert.deepEqual(sort(found), {
    end: [quiet.session],
    running: [
      { session: busy.session, program: 'python3', quietSec: 98_000 },
      { session: behind.session, program: 'sle[2Jep', quietSec: 99_000 }
    ],
    ours: 3
  })
})

test('붙어 있는 것, 다른 PC의 것, 이름 모양이 다른 것, 열린 탭의 것, 얼마 안 된 것은 건드리지 않는다', () => {
  const held = pane()
  const kept = [pane({ attached: true }), pane({ mark: `v1 pc=${newPcId()}` }), pane({ mark: '' }), pane({ session: 'idr_short' }), held, pane({ activity: 100_000 - 3600 })]
  const sorted = sort({ now: 100_000, panes: kept, processes: [shell] }, (session) => session === held.session)
  assert.deepEqual([sorted.end, sorted.running], [[], []])
  // 칸이 둘이면 하나라도 최근에 출력했으면 두고, 셸이 아닌 것이 있으면 알린다
  const session = newSessionName()
  const two = [pane({ session }), pane({ session, pid: 101, activity: 99_999 })]
  assert.deepEqual(sort({ now: 100_000, panes: two, processes: [shell, { pid: 101, ppid: 1, name: 'bash' }] }).end, [])
})

test('프로세스를 모르면 끝내지도 알리지도 않는다', () => {
  const panes = [pane(), pane({ pid: 555, command: 'python3' })]
  assert.deepEqual(sort({ now: 100_000, panes }), { end: [], running: [], ours: 2 })
  // 목록에 그 칸의 프로세스가 없으면 덜 읽은 것이다
  assert.equal(sort({ now: 100_000, panes: [panes[1]!], processes: [shell] }).running.length, 0)
})

test('서버의 답: 읽을 수 없으면 아무것도 하지 않는다', () => {
  const line = `pane=${newSessionName()}|0|1000|100|v1 pc=${PC}|py|thon`
  const found = parseLeftovers(answer([line, 'pane=x|0|nan|100||sh', 'junk']), limits)!
  assert.equal(found.now, 100_000)
  assert.equal(found.panes.length, 1)
  assert.equal(found.panes[0]!.command, 'py|thon')
  assert.deepEqual(found.processes, [{ pid: 100, ppid: 1, name: '/bin/bash' }])
  // busybox의 머리 줄은 넘긴다
  assert.equal(parseLeftovers(answer([line], ['  PID  PPID COMMAND', ' 100     1 sh']), limits)!.processes!.length, 1)
  assert.equal(parseLeftovers(answer([line], []), limits)!.processes, undefined)
  assert.equal(parseLeftovers(answer([line], Array(101).fill('1 1 a')), limits)!.processes, undefined)
  assert.equal(parseLeftovers(answer(Array(101).fill(line)), limits), undefined)
  assert.deepEqual(parseLeftovers(answer(['no server running on /tmp/x'], [], 1), limits), { now: 100_000, panes: [] })
  assert.deepEqual(parseLeftovers(answer(['error connecting to /tmp/x (No such file or directory)'], [], 1), limits), { now: 100_000, panes: [] })
  for (const bad of ['', answer(['lost server'], [], 1), answer(['sh: tmux: not found'], [], 127), '@@infradesk:begin\nrc=0\n@@infradesk:end']) assert.equal(parseLeftovers(bad, limits), undefined)
  assert.throws(() => cleanupCommand(['x; rm -rf /']))
})

const skip = { skip: noTmux || (/^tmux [12]\./.test(tmuxVersion) && '3.0보다 낮은 tmux'), timeout: 90_000 }

async function start(t: TestContext, options: ScreenOptions = {}) {
  const ssh = await tmuxServer(t)
  let on = true
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, ...options })
  const saved = await s.add(ssh.port)
  const notices: LeftoverNotice[][] = []
  const pool = createPool({
    data: s.data,
    signLine: createSignLine(),
    stepOptions: { log: { record: (entry) => void s.recorded.push(entry) }, os: 'mac', home: () => s.home, agentSocket: () => undefined },
    enabled: true,
    statusesChanged: () => {},
    infosChanged: () => {},
    dataChanged: () => {},
    connected: (id, connection) => (done = leftovers.connected(id, connection))
  })
  t.after(() => pool.closeAll())
  let done: Promise<void> | undefined
  const leftovers = createLeftovers({ data: s.data, log: { record: (entry) => void s.recorded.push(entry) }, terminals: s.terminals, connection: (id) => pool.connection(id), tmux: () => on, changed: (all) => void notices.push(all), quietMs: 1500 })
  /** 조회 연결을 맺고 정리가 끝날 때까지 */
  const connect = async (): Promise<void> => {
    pool.saved(saved.id, undefined)
    await until(() => done !== undefined, '조회 연결', 10_000)
    await done
  }
  /** 탭을 열고 그 안에서 친 뒤, 만들어진 세션 이름을 준다 */
  async function tab(command = ''): Promise<{ id: string; session: string }> {
    const before = new Set(ssh.sessions())
    const info = s.terminals.create(OWNER, saved.id, 80, 24)!
    assert.ok((await s.terminals.start(OWNER, info.id)).ok)
    await s.shows(info.id, 'P> ')
    if (command) {
      assert.ok(s.terminals.write(OWNER, info.id, `${command}; echo "R""DY"\r`))
      await s.shows(info.id, 'RDY')
    }
    return { id: info.id, session: ssh.sessions().find((name) => !before.has(name))! }
  }
  return { ssh, s, saved, pool, leftovers, notices, connect, tab, off: () => (on = false) }
}

test(`조용한 셸은 끝내고 돌고 있는 것만 알린다. 열어서 잇거나 끝낼 수 있다 (${tmuxVersion})`, skip, async (t) => {
  const { ssh, s, saved, leftovers, notices, connect, tab } = await start(t)
  const idle = await tab()
  const front = await tab('echo hi')
  assert.ok(s.terminals.write(OWNER, front.id, 'sleep 1000\r'))
  const behind = await tab('sleep 1001 & true')
  await sleep(300)
  s.terminals.closeOwner(OWNER)
  const held = await tab()
  ssh.tmux('new-session', '-d', '-s', 'mine', 'sleep 1002')
  const other = newSessionName()
  ssh.tmux('new-session', '-d', '-s', other, 'sleep 1003')
  ssh.tmux('set-option', '-t', `=${other}:`, '@infradesk', `v1 pc=${newPcId()}`)
  await sleep(3200)

  await connect()
  assert.deepEqual(ssh.sessions().sort(), [front.session, behind.session, held.session, 'mine', other].sort(), `끝낸 것은 조용한 셸(${idle.session})뿐`)
  assert.equal(notices.length, 1)
  const [notice] = notices[0]!
  assert.equal(notice!.serverId, saved.id)
  assert.deepEqual([...notice!.programs].sort(), ['sleep', 'sleep'])
  assert.ok(!JSON.stringify(notice).includes('idr_'), '화면에는 세션 이름을 주지 않는다')
  assert.ok(Date.now() - notice!.lastOutputAt >= 2000)
  assert.deepEqual(s.recorded.filter((e) => e.label.startsWith('남은')).map((e) => [e.label, e.requester, e.risk]), [
    ['남은 터미널 확인', 'app', 'read'],
    ['남은 터미널 정리', 'app', 'change']
  ])

  // 모르는 번호는 받지 않는다. 아는 번호는 한 번만
  assert.equal(leftovers.take(saved.id, 'nope'), undefined)
  const session = leftovers.take(saved.id, notice!.keys[0]!)!
  assert.equal(leftovers.take(saved.id, notice!.keys[0]!), undefined)
  const info = s.terminals.create(OWNER, saved.id, 80, 24, session)!
  assert.deepEqual(await s.terminals.start(OWNER, info.id), { ok: true, mode: { kind: 'tmux', resumed: true } })
  assert.equal(s.terminals.create(OWNER, saved.id, 80, 24, session), undefined, '이미 연 것')

  assert.equal(await leftovers.end(notice!.id), true)
  const left = [front.session, behind.session].filter((name) => name !== session)
  assert.ok(!ssh.sessions().includes(left[0]!) && ssh.sessions().includes(session))
  assert.deepEqual(leftovers.list(), [])
  assert.deepEqual(s.data.terminal.pendingEnds(saved.id), [])
  assert.ok(s.data.terminal.made(saved.id))
})

test('남은 세션 목록의 글 칸에 든 줄바꿈은 답의 줄이 되지 않는다', skip, async (t) => {
  const { ssh, tab } = await start(t)
  const { session } = await tab()
  ssh.tmux('set-option', '-t', `=${session}:`, '@infradesk', 'x\nrc=1\n@@infradesk:begin')
  const out = execFileSync('/bin/sh', ['-c', LEFTOVER_LIST.text], { env: ssh.env }).toString()
  assert.equal(parseLeftovers(out, limits)?.panes.length, 1)
  assert.equal(out.split('\n').filter((line) => line.startsWith('rc=')).length, 1)
})

test('앱을 켠 뒤 서버마다 한 번만 알리고, 남은 것이 없으면 다음부터 묻지 않는다', skip, async (t) => {
  const { ssh, s, saved, leftovers, notices, connect, tab, pool } = await start(t)
  await tab('sleep 1000 & true')
  s.terminals.closeOwner(OWNER)
  await sleep(3200)
  await connect()
  assert.equal(notices.length, 1)
  await leftovers.connected(saved.id, pool.connection(saved.id)!)
  assert.equal(notices.length, 1)
  assert.equal(await leftovers.end(notices[0]![0]!.id), true)
  assert.deepEqual(ssh.sessions(), [])
  await leftovers.connected(saved.id, pool.connection(saved.id)!)
  assert.equal(s.data.terminal.made(saved.id), false)
  const asked = ssh.commands.length
  await leftovers.connected(saved.id, pool.connection(saved.id)!)
  assert.equal(ssh.commands.length, asked)
})

test('tmux를 꺼도 끝내지 못해 적어 둔 것은 끝내고, 새로 정리하지는 않는다', skip, async (t) => {
  const { ssh, s, saved, connect, tab, off } = await start(t)
  const closed = await tab()
  const idle = await tab()
  s.terminals.closeOwner(OWNER)
  await s.data.terminal.addPendingEnd(saved.id, closed.session)
  off()
  await sleep(3200)
  await connect()
  assert.deepEqual(ssh.sessions(), [idle.session])
  assert.deepEqual(s.data.terminal.pendingEnds(saved.id), [])
  assert.ok(!ssh.commands.some((command) => command.includes('list-panes')))
})

test('끝내는 순간 누가 붙어 있으면 둔다', skip, async (t) => {
  const { ssh, s, tab } = await start(t)
  const idle = await tab()
  s.terminals.closeOwner(OWNER)
  const attached = await tab()
  await sleep(300)
  const out = execFileSync('/bin/sh', ['-c', cleanupCommand([idle.session, attached.session]).text], { env: ssh.env }).toString()
  assert.deepEqual(ssh.sessions(), [attached.session])
  assert.ok(out.includes(attached.session) && !out.includes(idle.session))
})

test('화면이 주는 번호는 main이 알려 준 것만 받고, 이름을 바로 주지 못한다', async () => {
  const made: unknown[][] = []
  const terminals = { create: (...args: unknown[]) => (made.push(args), { id: 'n', user: 'u', host: 'h' }) } as unknown as Terminals
  const taken: string[] = []
  const known = (_server: string, key: string) => (key === 'known' ? 'idr_session' : undefined)
  const leftovers = { list: () => [], find: known, take: (server: string, key: string) => (taken.push(key), known(server, key)), end: async () => true }
  const h = createTerminalHandlers(terminals, OWNER, leftovers)
  for (const key of ['other', newSessionName(), 5, {}]) assert.equal(h.create('s', 80, 24, { key }), undefined)
  assert.equal(made.length, 0)
  h.create('s', 80, 24, { key: 'known', tab: 3 })
  h.create('s', 80, 24, { tab: 4, restored: true })
  h.create('s', 80, 24, { tab: 'x', restored: 'yes' })
  assert.deepEqual(made, [
    [OWNER, 's', 80, 24, 'idr_session', 3],
    [OWNER, 's', 80, 24, undefined, 4, true],
    [OWNER, 's', 80, 24, undefined, undefined, false]
  ])
  assert.deepEqual(taken, ['known'])
  // 상한에 걸려 탭을 만들지 못하면 알림에서 빼지 않는다
  const full = createTerminalHandlers({ create: () => undefined } as unknown as Terminals, OWNER, leftovers)
  assert.equal(full.create('s', 80, 24, { key: 'known', tab: 3 }), undefined)
  assert.deepEqual(taken, ['known'])
  assert.equal(await h.leftoversEnd(5), false)
})

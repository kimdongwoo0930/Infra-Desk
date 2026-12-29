// 하던 화면 이어가기: 적는 것과 읽는 것, 그리고 진짜 tmux로 "껐다 켠 뒤"
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { newSessionName } from '../../src/main/commands/terminal/tmux'
import { createScreenHandlers } from '../../src/main/ipc/screenHandlers'
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import { createPool } from '../../src/main/ssh/pool/pool'
import { createLeftovers } from '../../src/main/ssh/terminal/leftovers'
import { createData, type DataService } from '../../src/main/store/dataService'
import { createTerminalData } from '../../src/main/store/terminalData'
import { createScreenData, parseLayout } from '../../src/main/store/screenData'
import { treeExpandedMax } from '../../src/shared/config/limits'
import { testCipher } from '../../src/main/store/testCipher'
import { OWNER, screen } from '../helpers/terminal'
import { tempDir } from '../helpers/temp'
import { noTmux, tmuxServer, tmuxVersion, until } from '../helpers/tmux'

const quiet = (): void => {}

test('열린 탭을 차례대로 적고, 모양이 틀린 것은 읽지 않는다. 화면의 글은 없다', async () => {
  const dir = tempDir()
  const store = createTerminalData(dir, quiet)
  const session = newSessionName()
  await store.saveTab('a', { no: 2, session })
  await store.saveTab('a', { no: 1 })
  await store.saveTab('a', { no: 2, session })
  assert.deepEqual(createTerminalData(dir, quiet).tabs('a'), [{ no: 2, session }, { no: 1 }])
  assert.ok(store.savedSession(session))
  await store.dropTab('a', 2)
  await store.dropTab('a', 1)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'terminal.json'), 'utf8')).servers, {})

  const bad = [{ no: 1, session: 'idr_x; rm -rf /' }, { no: 0 }, { no: 1.5 }, { no: '3' }, { no: 4 }, { no: 4 }, ...Array.from({ length: 200 }, (_, i) => ({ no: 10 + i }))]
  writeFileSync(join(dir, 'terminal.json'), JSON.stringify({ version: 1, pc: '', servers: { a: { end: [], tabs: bad } } }))
  const read = createTerminalData(dir, quiet).tabs('a')
  assert.deepEqual(read.slice(0, 2), [{ no: 4 }, { no: 10 }])
  assert.equal(read.length, 64)
})

test('0.0.1·앞 develop의 terminal.json(탭 없음)을 그대로 읽는다', () => {
  const dir = tempDir()
  const session = newSessionName()
  writeFileSync(join(dir, 'terminal.json'), JSON.stringify({ version: 1, pc: 'a'.repeat(32), servers: { a: { made: true, end: [session] } } }))
  const store = createTerminalData(dir, () => assert.fail('알릴 것이 없다'))
  assert.deepEqual([store.made('a'), store.pendingEnds('a'), store.tabs('a')], [true, [session], []])
})

test('저장하다 꺼져도 앞의 온전한 모습을 읽는다', async () => {
  const dir = tempDir()
  const first = createScreenData(dir, quiet)
  first.save({ view: 'a', servers: { a: { tabs: ['edit'], active: 'edit' } } })
  await first.idle()
  // 임시 파일에 반만 쓰고 실패한 것처럼
  const broken = createScreenData(dir, quiet, async (handle) => {
    await handle.writeFile('{"version":1,"view"')
    throw Object.assign(new Error('꺼짐'), { code: 'ENOSPC' })
  })
  broken.save({ view: null, servers: {} })
  await broken.idle()
  // 쓰다 만 임시 파일이 남은 채로 꺼진 것
  writeFileSync(join(dir, 'screen.json.tmp-000000000000'), '{"ver')
  assert.deepEqual(createScreenData(dir, quiet).get(), { view: 'a', servers: { a: { tabs: ['edit'], active: 'edit' } } })
  assert.ok(readdirSync(dir).includes('screen.json'))
})

async function saved(dir: string): Promise<{ data: DataService; id: string }> {
  const data = createData({ dir, home: tempDir(), cipher: testCipher, report: quiet })
  const group = data.groups.list()[0]!
  const result = await data.servers.save({ name: 's', groupId: group.id, host: '127.0.0.1', port: 22, user: 'u', auth: { kind: 'tailscale-ssh' }, source: 'manual' })
  assert.ok(result.ok)
  return { data, id: result.value.id }
}

test('되돌려주는 모양: 세션 이름 없이, 기록이 없는 탭은 빼고, 모양을 못 적은 탭은 붙인다', async () => {
  const { data, id } = await saved(tempDir())
  const session = newSessionName()
  await data.terminal.saveTab(id, { no: 1, session })
  await data.terminal.saveTab(id, { no: 3 })
  const h = createScreenHandlers(data)
  // 2는 끝난 셸, 'x'와 파일 탭은 모양이 아니다
  h.save({ view: id, servers: { [id]: { tabs: ['edit', 'terminal-2', 'terminal-1', 'x', 'file-1'], active: 'terminal-1' }, gone: { tabs: ['edit'], active: 'edit' } } })
  await data.screen.idle()
  const first = h.restore()
  assert.deepEqual(first, {
    after: 'restart',
    view: id,
    servers: { [id]: { tabs: ['edit', 'terminal-1', 'terminal-3'], active: 'terminal-1' } },
    terminals: { [id]: { 'terminal-1': { tmux: true }, 'terminal-3': { tmux: false } } },
    suspect: []
  })
  assert.ok(!JSON.stringify(first).includes(session))
  assert.equal(h.restore().after, 'reopen')
  for (const junk of [null, 5, 'x', { view: 1 }, { servers: [] }]) h.save(junk)
  assert.equal(data.screen.get().view, id)
})

test('설정을 끄고 켜면 홈에서 시작하고 탭이 없다. 남은 세션의 정리 표시는 남는다', async () => {
  const dir = tempDir()
  const { data, id } = await saved(dir)
  await data.terminal.markMade(id)
  await data.terminal.saveTab(id, { no: 1, session: newSessionName() })
  data.screen.save({ view: id, servers: { [id]: { tabs: ['terminal-1'], active: 'terminal-1' } } })
  await data.screen.idle()
  await data.settings.update({ general: { restoreSession: false } })
  assert.deepEqual(createScreenHandlers(data).restore(), { after: 'restart', view: null, servers: {}, terminals: {}, suspect: [] })
  assert.ok(data.terminal.made(id))
  // 지우는 쓰기가 끝난 뒤에 임시 폴더를 지운다
  await data.idle()
})

test('파일 트리의 모양은 경로만 거르고 상한까지 적는다. 0.0.2의 것은 그대로 읽는다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'screen.json'), JSON.stringify({ version: 1, view: 'a', servers: { a: { tabs: ['edit'], active: 'edit' } } }))
  assert.deepEqual(createScreenData(dir, () => assert.fail('알릴 것이 없다')).get(), { view: 'a', servers: { a: { tabs: ['edit'], active: 'edit' } } })

  const many = Array.from({ length: 300 }, (_, i) => `/h/d${i}`)
  const trees = {
    ok: { root: '/h', expanded: ['/h/a', '/h/a', 'rel', '/h/../x', '/h/\uFFFD', '/h/n\0', 5, '/h/b', ...many], selected: '../x', entries: ['/secret'] },
    bad: { root: 'h', expanded: [], selected: null },
    odd: 'tree'
  }
  const store = createScreenData(dir, quiet)
  store.save(parseLayout({ view: null, servers: Object.fromEntries(Object.entries(trees).map(([id, tree]) => [id, { tabs: [], active: 'x', tree }])) })!)
  assert.ok(store.busy, '모아서 적는다')
  await store.idle()
  const read = createScreenData(dir, quiet).get().servers
  assert.deepEqual([read['bad'], read['odd']], [{ tabs: [], active: 'overview' }, { tabs: [], active: 'overview' }])
  assert.equal(read['ok']!.tree!.expanded.length, treeExpandedMax)
  assert.deepEqual([read['ok']!.tree!.expanded.slice(0, 3), read['ok']!.tree!.selected, Object.keys(read['ok']!.tree!)], [['/h/a', '/h/b', '/h/d0'], null, ['root', 'expanded', 'selected']])
})

test('화면의 모양은 모아서 한 번 적고, 기다리는 동안은 쓰던 것이 있다고 한다', async () => {
  const dir = tempDir()
  let writes = 0
  const store = createScreenData(dir, quiet, async (handle, text) => {
    writes++
    await handle.writeFile(text)
  }, 30)
  for (let i = 0; i < 20; i++) store.save({ view: `v${i}`, servers: {} })
  assert.deepEqual([writes, store.busy], [0, true])
  await sleep(120)
  assert.deepEqual([writes, store.busy, createScreenData(dir, quiet).get().view], [1, false, 'v19'])
})

const skip = { skip: noTmux || (/^tmux [12]\./.test(tmuxVersion) && '3.0보다 낮은 tmux'), timeout: 90_000 }

/** 앱을 한 번 켠 것: 같은 데이터 폴더로 터미널들을 새로 만든다 */
async function app(t: TestContext) {
  const ssh = await tmuxServer(t)
  const first = screen(t, [ssh.port], { tmux: () => true, settleMs: 100 })
  const server = await first.add(ssh.port)
  async function tab(s: typeof first, no: number): Promise<string> {
    const info = s.terminals.create(OWNER, server.id, 80, 24, undefined, no)!
    const result = await s.terminals.start(OWNER, info.id)
    assert.ok(result.ok, JSON.stringify(result))
    await s.shows(info.id, 'P> ')
    return info.id
  }
  return { ssh, first, server, tab }
}

test(`껐다 켜면 세션이 남고, 정리가 되살리기보다 먼저 돌아도 끝내지 않고, 같은 세션에 붙는다 (${tmuxVersion})`, skip, async (t) => {
  const { ssh, first, server, tab } = await app(t)
  const a = await tab(first, 1)
  first.terminals.write(OWNER, a, 'echo ke""pt-screen\r')
  await first.shows(a, 'kept-screen')
  await tab(first, 2)
  first.terminals.closeAll()
  await first.data.idle()
  assert.equal(ssh.sessions().length, 2)
  await sleep(3200)

  // 다시 켠 앱. 화면이 무엇을 되살리기 전에 조회 연결의 정리가 먼저 돈다
  const next = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, home: first.home, dir: first.dir })
  let done: Promise<void> | undefined
  const log = { record: (): void => {} }
  const pool = createPool({
    data: next.data,
    signLine: createSignLine(),
    stepOptions: { log, os: 'mac', home: () => next.home, agentSocket: () => undefined },
    enabled: true,
    statusesChanged: quiet,
    infosChanged: quiet,
    dataChanged: quiet,
    connected: (id, connection) => (done = leftovers.connected(id, connection))
  })
  t.after(() => pool.closeAll())
  const leftovers = createLeftovers({ data: next.data, log, terminals: next.terminals, connection: (id) => pool.connection(id), tmux: () => true, changed: () => assert.fail('쥔 것은 알리지 않는다'), quietMs: 1500 })
  pool.saved(server.id, undefined)
  await until(() => done !== undefined, '조회 연결', 10_000)
  await done
  assert.equal(ssh.sessions().length, 2, '되살릴 탭의 세션은 쥔 것이다')

  const logins = ssh.logins()
  // 모두 다시 연결
  const restored = [1, 2].map((no) => next.terminals.create(OWNER, server.id, 80, 24, undefined, no, true)!)
  const results = await Promise.all(restored.map((info) => next.terminals.start(OWNER, info.id)))
  assert.deepEqual(results, [{ ok: true, mode: { kind: 'tmux', resumed: true } }, { ok: true, mode: { kind: 'tmux', resumed: true } }])
  await next.shows(restored[0]!.id, 'kept-screen')
  assert.equal(ssh.logins() - logins, 1, '탭이 둘이어도 로그인은 한 번')

  // exit한 탭과 ×한 탭은 적어 둔 것에서 빠진다
  next.terminals.write(OWNER, restored[0]!.id, 'exit\r')
  await next.ended(restored[0]!.id)
  assert.deepEqual(next.data.terminal.tabs(server.id).map((saved) => saved.no), [2])
  next.terminals.close(OWNER, restored[1]!.id)
  assert.deepEqual(next.data.terminal.tabs(server.id), [])
  await until(() => ssh.sessions().length === 0, '세션이 끝남')
})

test('연결하기 전에 ×하면 조회 연결로 끝내고, 연결이 없으면 적어 둔다. 서버를 지울 때도 끝낸다', skip, async (t) => {
  const { ssh, first, server, tab } = await app(t)
  for (const no of [1, 2, 3, 4]) await tab(first, no)
  first.terminals.closeAll()
  await first.data.idle()
  const next = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, home: first.home, dir: first.dir })
  // 연결이 없을 때
  await next.terminals.forget(server.id, 1)
  assert.equal(next.data.terminal.pendingEnds(server.id).length, 1)
  assert.equal(ssh.sessions().length, 4)
  // 그 서버에 터미널 연결이 생기면 그것으로
  const info = next.terminals.create(OWNER, server.id, 80, 24, undefined, 2, true)!
  assert.ok((await next.terminals.start(OWNER, info.id)).ok)
  await until(() => ssh.sessions().length === 3, '적어 둔 것도 끝남')
  await next.terminals.forget(server.id, 3)
  assert.equal(ssh.sessions().length, 2)
  assert.deepEqual(next.data.terminal.tabs(server.id).map((saved) => saved.no), [2, 4])
  // 서버를 지우기 직전: 연결하지 않은 4와 붙어 있는 2의 세션을 모두 끝내고 확인한다
  assert.equal(await next.terminals.endSaved(server.id), false)
  assert.equal(ssh.sessions().length, 0)
  assert.equal(next.ends.get(info.id)?.reason, 'removed')
  // 끊긴 채 열려 있는 탭의 것도 서버에 닿으면 끝낸다
  const open = async (no: number) => {
    const made = next.terminals.create(OWNER, server.id, 80, 24, undefined, no)!
    assert.ok((await next.terminals.start(OWNER, made.id)).ok)
    return made.id
  }
  const lost = await open(5)
  for (const socket of ssh.sockets) socket.destroy()
  await until(() => next.ends.has(lost), '끊김 알림')
  // 서버에 닿지 못한다: 확인하지 못했다
  assert.equal(await next.terminals.endSaved(server.id), true)
  assert.equal(ssh.sessions().length, 1)
  // 서버에 다시 닿은 것: 다른 탭을 연다
  await open(6)
  assert.equal(ssh.sessions().length, 2)
  assert.equal(await next.terminals.endSaved(server.id), false)
  assert.equal(ssh.sessions().length, 0)
})

test('저장한 세션이 없는 서버를 지우면 남을 것도 없다', skip, async (t) => {
  const ssh = await tmuxServer(t)
  const s = screen(t, [ssh.port], { tmux: () => true })
  assert.equal(await s.terminals.endSaved((await s.add(ssh.port)).id), false)
})

test('서버를 지울 때 답이 오지 않으면 잠깐만 기다린다', skip, async (t) => {
  let silent = false
  const ssh = await tmuxServer(t, { rewrite: (command) => (silent && command.includes('kill-session') ? 'sleep 20' : command) })
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100 })
  const server = await s.add(ssh.port)
  const info = s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!
  assert.ok((await s.terminals.start(OWNER, info.id)).ok)
  await s.shows(info.id, 'P> ')
  // 다른 탭 하나가 연결을 쥐고, 첫 탭의 것은 끝내야 하는 상태로
  const other = s.terminals.create(OWNER, server.id, 80, 24, undefined, 2)!
  assert.ok((await s.terminals.start(OWNER, other.id)).ok)
  await s.data.terminal.saveTab(server.id, { no: 3, session: newSessionName() })
  silent = true
  const began = performance.now()
  assert.equal(await s.terminals.endSaved(server.id), true, '답이 없는 것은 확인하지 못한 것')
  assert.ok(performance.now() - began < 5000)
})

test('터미널 연결이 끊겼어도 조회 연결이 살아 있으면 ×할 때 바로 끝낸다', skip, async (t) => {
  const ssh = await tmuxServer(t)
  let pool: ReturnType<typeof createPool> | undefined
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, connection: (id) => pool?.connection(id) })
  const server = await s.add(ssh.port)
  const info = s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!
  assert.ok((await s.terminals.start(OWNER, info.id)).ok)
  await s.shows(info.id, 'P> ')
  for (const socket of ssh.sockets) socket.destroy()
  await until(() => s.ends.has(info.id), '끊김 알림')
  pool = createPool({ data: s.data, signLine: createSignLine(), stepOptions: { log: { record: quiet }, os: 'mac', home: () => s.home, agentSocket: () => undefined }, enabled: true, statusesChanged: quiet, infosChanged: quiet, dataChanged: quiet })
  t.after(() => pool!.closeAll())
  pool.saved(server.id, undefined)
  await until(() => Boolean(pool!.connection(server.id)), '조회 연결', 10_000)
  s.terminals.close(OWNER, info.id)
  await until(() => ssh.sessions().length === 0, '바로 끝남')
})

test('"인터넷에서 받음" 표시의 알림은 한 번만이고, 껐다 켜도, 화면을 적거나 비워도 남는다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'screen.json'), JSON.stringify({ version: 1, view: 'a', servers: {} }))
  const first = createScreenData(dir, () => assert.fail('알릴 것이 없다'))
  assert.deepEqual([first.claimMarkNotice(), first.claimMarkNotice()], [true, false])
  assert.deepEqual(first.get(), { view: 'a', servers: {} })
  first.save({ view: 'b', servers: {} })
  await first.clear()
  assert.equal(createScreenData(dir, () => assert.fail('알릴 것이 없다')).claimMarkNotice(), false)
})

// tmux로 여는 터미널(다시 붙은 화면, 닫기, 안 되는 때): 진짜 tmux와 127.0.0.1의 SSH 서버. 없으면 건너뛴다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { handles } from '../helpers/net'
import { quiet } from '../helpers/pool'
import { OWNER } from '../helpers/terminal'
import { draw, leftovers, noTmux, tmuxVersion, until } from '../helpers/tmux'
import { skip, start } from '../helpers/tmux-screen'

const old = /^tmux (2\.|3\.[01])/.test(tmuxVersion)

for (const [name, set, wanted] of [
  ['켜 둔 것은 켠 채', "printf '\\033[?2004h';", true],
  ['끈 것은 끈 채', "printf '\\033[?2004l';", false],
  ['본 적이 없으면 켜고', '', undefined]
] as const) {
  test(`앞이 셸이 아닐 때 다시 붙으면 붙여넣기 감싸기는 ${name}`, skip, async (t) => {
    const { ssh, s, chunks, type, tab, cut, again } = await start(t)
    // bash 5.1부터는 셸이 스스로 켜고 끄므로 "본 적이 없는" 것이 되지 않는다. 첫 프롬프트 전에 끈다
    if (set === '') writeFileSync(`${ssh.home}/.inputrc`, 'set enable-bracketed-paste off\n')
    const { id } = await tab()
    type(id, `${set} echo "R""DY"; cat\r`)
    await s.shows(id, 'RDY')
    await cut(id)
    await again(id)
    await s.shows(id, 'RDY')
    await sleep(300)
    const { terminal } = await draw(chunks(id))
    // 3.7부터는 tmux가 알려 줘서 본 적이 없으면 꺼짐이다
    const knows = !/^tmux 3\.[0-6]/.test(tmuxVersion)
    assert.equal(terminal.modes.bracketedPasteMode, wanted ?? !knows)
  })
}

test('다시 붙으면 커서 모양과 포커스 알림이 그대로다', skip, async (t) => {
  const { s, chunks, type, tab, cut, again } = await start(t)
  const { id } = await tab()
  type(id, `printf '\\033[5 q\\033[?1004h'; echo "R""DY"; cat\r`)
  await s.shows(id, 'RDY')
  await cut(id)
  await again(id)
  await s.shows(id, 'RDY')
  await sleep(300)
  const { terminal } = await draw(chunks(id))
  assert.equal(terminal.modes.sendFocusMode, true)
  const cursor = (terminal as unknown as { _core: { coreService: { decPrivateModes: { cursorStyle?: string; cursorBlink?: boolean } } } })._core.coreService.decPrivateModes
  assert.deepEqual([cursor.cursorStyle, cursor.cursorBlink], ['bar', true])
})

for (const [how, wipe] of [
  ['[화면 지우기]', (s: { terminals: { clear(owner: number, id: string): void } }, id: string) => s.terminals.clear(OWNER, id)],
  ['셸의 clear', undefined]
] as const) {
  // `clear`로 지운 화면이 기록에 남지 않게 하는 설정은 3.3부터다
  const before33 = !wipe && /^tmux 3\.[0-2]/.test(tmuxVersion)
  test(`${how} 뒤에 다시 붙어도 지운 글이 돌아오지 않는다`, before33 ? { skip: '3.3보다 낮은 tmux' } : skip, async (t) => {
    const { s, chunks, type, run, tab, cut, again } = await start(t)
    const { id } = await tab()
    await run(id, "i=0; while [ $i -lt 100 ]; do echo old-$i; i=$((i+1)); done")
    if (wipe) {
      // 화면에 보이는 줄은 서버에 남는다. 기록만 본다
      wipe(s, id)
    } else {
      type(id, "printf '\\033[H\\033[2J\\033[3J'\r")
    }
    await run(id, 'echo after')
    await cut(id)
    await again(id)
    await s.shows(id, 'after')
    await sleep(300)
    const { text } = await draw(chunks(id))
    assert.ok(!text.includes('old-10\n'), text.slice(0, 200))
    if (!wipe) assert.ok(!text.includes('old-99'), text)
  })
}

test('켠 프로그램이 끊긴 동안 끝나 셸이 앞이면 커서 모양과 포커스 알림을 켜지 않는다', skip, async (t) => {
  const { s, chunks, type, tab, cut, again } = await start(t)
  const { id } = await tab()
  type(id, `printf '\\033[5 q\\033[?1004h'; echo "R""DY"; sleep 2; printf '\\033[?1004l\\033[0 q'\r`)
  await s.shows(id, 'RDY')
  await cut(id)
  await sleep(2500)
  await again(id)
  await s.shows(id, 'RDY')
  await sleep(300)
  const { terminal } = await draw(chunks(id))
  assert.equal(terminal.modes.sendFocusMode, false)
})

test('어떻게 열렸는지는 그 셸의 첫 글보다 먼저 간다', skip, async (t) => {
  const { s, run, tab, cut, again } = await start(t)
  const { id } = await tab()
  await run(id, 'echo one')
  await cut(id)
  await again(id)
  assert.deepEqual(s.modes.map((m) => [m.id, m.mode, m.before]), [
    [id, { kind: 'tmux', resumed: false }, 0],
    [id, { kind: 'tmux', resumed: true }, 0]
  ])
})

for (const [program, command, quit] of [
  ['vim', 'vim -u NONE -N long.txt', '\x1b:q!\r'],
  ['less', 'less long.txt', 'q']
] as const) {
  test(`${program} 안에서 끊고 다시 붙으면 같은 화면이고, 나가면 앞 글이 돌아온다`, skip, async (t) => {
    const { s, chunks, type, run, tab, cut, again } = await start(t)
    const { id } = await tab()
    await run(id, 'seq 50 > long.txt; clear; seq 1000 1060')
    type(id, `${command}\r`)
    await sleep(1000)
    type(id, program === 'vim' ? '10G' : '\x1b[B')
    await sleep(500)
    const before = await draw(chunks(id))
    const shown = (terminal: typeof before.terminal) => ({
      alternate: terminal.buffer.active.type,
      cursor: [terminal.buffer.active.cursorX, terminal.buffer.active.cursorY],
      lines: Array.from({ length: terminal.rows }, (_, y) => terminal.buffer.active.getLine(terminal.buffer.active.baseY + y)!.translateToString(true).trimEnd()),
      keys: terminal.modes.applicationCursorKeysMode
    })
    assert.equal(before.terminal.buffer.active.type, 'alternate')
    await cut(id)
    await again(id)
    await sleep(1000)
    const after = await draw(chunks(id))
    assert.deepEqual(shown(after.terminal), shown(before.terminal))
    for (const key of quit) {
      type(id, key)
      await sleep(100)
    }
    await run(id, 'echo back')
    const left = await draw(chunks(id))
    assert.equal(left.terminal.buffer.active.type, 'normal')
    for (let n = 1000; n <= 1060; n++) assert.equal(left.lines.filter((line) => line === String(n)).length, 1, `${n}`)
    assert.equal(s.ends.size, 0)
  })
}

test('Home, End, F1~F12, Ctrl+방향키가 xterm이 보내는 바이트 그대로 간다', skip, async (t) => {
  const { s, type, tab } = await start(t)
  const { id } = await tab()
  const keys = ['\x1b[H', '\x1b[F', '\x1bOH', '\x1bOF', '\x1bOP', '\x1bOQ', '\x1bOR', '\x1bOS', '\x1b[15~', '\x1b[17~', '\x1b[18~', '\x1b[19~', '\x1b[20~', '\x1b[21~', '\x1b[23~', '\x1b[24~', '\x1b[1;5A', '\x1b[1;5B', '\x1b[1;5C', '\x1b[1;5D'].join('')
  type(id, `stty raw -echo; echo "RE""ADY"; dd bs=1 count=${keys.length} 2>/dev/null | od -An -tx1 | tr -d ' \\n'; stty sane; echo "KE""YS"\r`)
  await s.shows(id, 'READY')
  await sleep(200)
  type(id, keys)
  await s.shows(id, 'KEYS')
  assert.ok(s.text(id).includes(Buffer.from(keys).toString('hex')), s.text(id))
})

test('×는 세션을 끝내고, 마지막 탭이면 끝난 뒤에 연결을 닫는다. 화면이 없어지는 것은 세션을 남긴다', skip, async (t) => {
  const before = handles()
  const { ssh, s, saved, tab } = await start(t)
  const a = await tab()
  const b = await tab()
  assert.equal(ssh.sessions().length, 2)
  s.terminals.close(OWNER, a.id)
  await until(() => ssh.sessions().length === 1, '한 세션 끝남')
  s.terminals.close(OWNER, b.id)
  await until(() => ssh.sessions().length === 0, '마지막 세션 끝남')
  await quiet(before, ssh)
  assert.deepEqual(s.data.terminal.pendingEnds(saved.id), [])
  assert.deepEqual(s.recorded.filter((e) => e.label === '터미널 끝내기').map((e) => e.result), ['ok', 'ok'])
  assert.ok(!s.recorded.some((e) => e.command.includes('send-keys') || e.command.includes('capture-pane')))
  assert.equal(s.ends.size, 0)

  const c = await tab()
  s.terminals.closeOwner(OWNER)
  await quiet(before, ssh)
  assert.equal(ssh.sessions().length, 1, c.id)
})

test('끊긴 채 ×한 세션은 적어 두고 다음에 붙을 때 끝낸다', skip, async (t) => {
  const { ssh, s, saved, tab, cut } = await start(t)
  const a = await tab()
  const [name] = ssh.sessions()
  await cut(a.id)
  s.terminals.close(OWNER, a.id)
  await sleep(100)
  assert.deepEqual(s.data.terminal.pendingEnds(saved.id), [name])
  await tab()
  await until(() => ssh.sessions().length === 1 && !ssh.sessions().includes(name!), '남은 세션 끝남')
  await until(() => s.data.terminal.pendingEnds(saved.id).length === 0, '적은 것 지움')
})

test('서버를 목록에서 지우면 열린 터미널의 세션을 끝낸다', skip, async (t) => {
  const { ssh, s, saved, tab } = await start(t)
  await tab()
  assert.ok((await s.data.servers.remove(saved.id)).ok)
  s.terminals.serversChanged()
  await until(() => ssh.sessions().length === 0, '세션 끝남')
  await until(() => ssh.sockets.size === 0, '연결 닫힘')
  assert.deepEqual(s.data.terminal.pendingEnds(saved.id), [])
})

test('셸이 끝나면 exit (종료 코드는 넘기지 않는다)', skip, async (t) => {
  const { ssh, s, type, tab } = await start(t)
  const { id } = await tab()
  type(id, 'exit 7\r')
  await s.ended(id)
  assert.deepEqual({ ...s.ends.get(id), at: 0 }, { id, type: 'end', reason: 'exit', at: 0 })
  assert.equal(ssh.sessions().length, 0)
})

test('탭 12개: 연결 하나에 10채널까지 열고, 넘으면 연결을 하나 더. 꽉 찬 연결의 탭도 ×로 끝난다', skip, async (t) => {
  const { ssh, s, saved, tab } = await start(t)
  const tabs = []
  for (let i = 0; i < 12; i++) tabs.push(await tab())
  assert.ok(tabs.every((one) => one.mode.kind === 'tmux'), JSON.stringify(tabs.map((one) => one.mode)))
  assert.equal(s.terminals.links(saved.id), 2)
  assert.equal(ssh.sessions().length, 12)
  s.terminals.close(OWNER, tabs[0]!.id)
  await until(() => ssh.sessions().length === 11, '끝남')
  for (const one of tabs.slice(1)) s.terminals.close(OWNER, one.id)
  await until(() => ssh.sessions().length === 0, '모두 끝남', 15_000)
  await until(() => ssh.sockets.size === 0, '연결 닫힘')
})

test('tmux가 3.0보다 낮으면 일반 셸로 열고 까닭을 준다', { skip: noTmux }, async (t) => {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
  const dir = mkdtempSync('/tmp/idt-old-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(`${dir}/tmux`, '#!/bin/sh\necho tmux 2.7\n')
  chmodSync(`${dir}/tmux`, 0o755)
  const { s, saved } = await start(t, {}, { path: `${dir}:/usr/bin:/bin` })
  const info = s.terminals.create(OWNER, saved.id, 80, 24)!
  assert.deepEqual(await s.terminals.start(OWNER, info.id), { ok: true, mode: { kind: 'shell', why: 'old' } })
})

test('3.2 전의 tmux는 읽기를 멈추지 않고, 밀리면 버린 뒤 다시 채운다', { skip: skip.skip || (!old || /3\.2/.test(tmuxVersion) ? '읽기를 멈출 수 있는 tmux' : false), timeout: 90_000 }, async (t) => {
  const { ssh, s, chunks, type, run } = await start(t, { ack: false, tmuxLimits: { dropBytes: 256 * 1024, lowBytes: 32 * 1024 } })
  const id = s.terminals.create(OWNER, s.data.servers.list()[0]!.id, 80, 24)!.id
  assert.ok((await s.terminals.start(OWNER, id)).ok)
  /** 느린 화면: 40ms마다 64KB씩 그렸다고 알린다 */
  let drawn = 0
  const slow = setInterval(() => {
    const piece = Math.min(64 * 1024, s.bytes(id) - drawn)
    if (piece > 0) s.terminals.ack(OWNER, id, piece)
    drawn += piece
  }, 40)
  t.after(() => clearInterval(slow))
  await s.shows(id, 'P> ')
  const rss = (): number => Math.max(0, ...leftovers(ssh.home).map((pid) => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString()) || 0))
  const before = rss()
  type(id, 'yes\r')
  const seen: number[] = []
  for (let i = 0; i < 8; i++) {
    await sleep(1000)
    seen.push(Math.round(rss() / 1024))
  }
  const began = performance.now()
  type(id, '\x03')
  await run(id, 'echo stopped')
  const stopped = Math.round(performance.now() - began)
  t.diagnostic(`yes 8초: tmux ${Math.round(before / 1024)}MB → [${seen}]MB, ^C 뒤 ${stopped}ms, 다시 채움 ${s.refills.length}번, 받은 것 ${Math.round(s.bytes(id) / 1024)}KB`)
  assert.ok(s.refills.length >= 1)
  assert.ok(Math.max(...seen) < 200, `${seen}`)
  assert.ok(stopped < 5000)
  assert.match((await draw(chunks(id))).text, /stopped\nMARK/)
  // 옮겨 갔던 빈 세션은 남지 않는다
  await until(() => ssh.sessions().length === 1, `남은 세션 ${ssh.sessions()}`)

  // 쏟아지는 중(빈 세션에 가 있을 수 있다)에 ×를 눌러도, 끊겨도 빈 세션까지 사라진다
  type(id, 'yes\r')
  await sleep(1500)
  s.terminals.close(OWNER, id)
  await until(() => ssh.sessions().length === 0, `남은 세션 ${ssh.sessions()}`)
})

for (const [name, said, tries] of [
  ['꺼지던 서버에 걸리면 한 번 더', 'server exited unexpectedly', 2],
  ['다른 까닭이면 한 번만', 'open terminal failed', 1]
] as const) {
  test(`tmux가 열리지 않으면 같은 탭에서 일반 셸로 연다. ${name}`, { skip: noTmux }, async (t) => {
    const { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
    const dir = mkdtempSync('/tmp/idt-bad-')
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(`${dir}/tmux`, `#!/bin/sh\nif [ "$1" = -V ]; then echo tmux 3.8; exit; fi\ncase "$*" in *new-session*) echo x >> ${dir}/tries; echo "${said}" >&2;; esac\nexit 1\n`)
    chmodSync(`${dir}/tmux`, 0o755)
    const { s, saved } = await start(t, { tmuxLimits: {} }, { path: `${dir}:/usr/bin:/bin` })
    const info = s.terminals.create(OWNER, saved.id, 80, 24)!
    assert.deepEqual(await s.terminals.start(OWNER, info.id), { ok: true, mode: { kind: 'shell', why: 'failed' } })
    assert.equal(readFileSync(`${dir}/tries`, 'utf8').length, tries * 2)
  })
}

/** 서버의 답이 흐르다가, 표시 파일이 있으면 다시 채우는 첫 답(상태 줄) 뒤로는 아무것도 내지 않는 필터 */
const SWALLOW = `
import os,sys
held=b''
quiet=False
while True:
  data=os.read(0,65536)
  if not data: break
  held+=data
  *lines,held=held.split(b'\\n')
  for line in lines:
    if not quiet:
      os.write(1,line+b'\\n')
      quiet = line.count(b'|')>10 and os.path.exists(sys.argv[1])
`

test('다시 채우는 답이 오지 않으면 끊긴 것으로 끝내고, 세션은 두고 다시 연결할 수 있다', skip, async (t) => {
  let filter = ''
  const server = { rewrite: (command: string) => (command.includes('new-session -A') ? `${command} | python3 -I ${filter}/swallow.py ${filter}/on` : command) }
  const { ssh, s, run, tab, cut, again } = await start(t, { tmuxLimits: { refillDeadlineMs: 1500 } }, server)
  filter = ssh.home
  writeFileSync(`${filter}/swallow.py`, SWALLOW)
  const { id } = await tab()
  await run(id, 'echo kept')
  const sessions = ssh.sessions()
  await cut(id)
  writeFileSync(`${filter}/on`, '')
  const began = performance.now()
  await again(id)
  await until(() => s.ends.get(id)?.reason === 'lost', '끊김', 10_000)
  assert.ok(performance.now() - began >= 1400)
  assert.deepEqual(ssh.sessions(), sessions)
  rmSync(`${filter}/on`)
  s.ends.delete(id)
  s.received.set(id, [])
  assert.deepEqual(await again(id), { kind: 'tmux', resumed: true })
  await s.shows(id, 'kept')
})

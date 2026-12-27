// tmux로 여는 터미널: 진짜 tmux와 127.0.0.1의 SSH 서버. 없으면 건너뛴다
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { SESSION_NAME } from '../../src/main/commands/terminal/tmux'
import { handles } from '../helpers/net'
import { quiet } from '../helpers/pool'
import { OWNER, screen, type ScreenOptions } from '../helpers/terminal'
import { draw, leftovers, noTmux, tmuxPath, tmuxServer, tmuxVersion, until } from '../helpers/tmux'

const old = /^tmux (2\.|3\.[01])/.test(tmuxVersion)
/** 3.0보다 낮으면 일반 셸로 연다 */
const tooOld = /^tmux [12]\./.test(tmuxVersion)

async function start(t: TestContext, options: ScreenOptions = {}, server: Parameters<typeof tmuxServer>[1] = {}) {
  const ssh = await tmuxServer(t, server)
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, ...options })
  const saved = await s.add(ssh.port)
  const chunks = (id: string): Buffer[] => s.received.get(id) ?? []
  const type = (id: string, text: string): void => assert.equal(s.terminals.write(OWNER, id, text), true)
  /** 명령이 다 돌면 찍히는 표시를 기다린다. 친 글의 되울림과 섞이지 않게 둘로 나눠 적는다 */
  let marks = 0
  const run = async (id: string, command: string, ms = 20_000): Promise<void> => {
    const n = ++marks
    type(id, `${command}; echo "MARK""${n}"\r`)
    await s.shows(id, `MARK${n}`, ms)
  }
  async function tab(cols = 80, rows = 24) {
    const info = s.terminals.create(OWNER, saved.id, cols, rows)!
    const result = await s.terminals.start(OWNER, info.id)
    assert.ok(result.ok, JSON.stringify(result))
    await s.shows(info.id, 'P> ')
    return { id: info.id, mode: result.mode }
  }
  /** 화면이 새로 고쳐진 것처럼: 채널만 닫고, 같은 세션을 쥔 채 다시 붙으려면 연결을 끊는다 */
  const cut = async (id: string): Promise<void> => {
    for (const connection of ssh.sockets) connection.destroy()
    await until(() => s.ends.has(id), '끊김 알림')
    assert.equal(s.ends.get(id)!.reason, 'lost')
    s.ends.delete(id)
    s.received.set(id, [])
  }
  const again = async (id: string) => {
    const result = await s.terminals.start(OWNER, id)
    assert.ok(result.ok, JSON.stringify(result))
    return result.mode
  }
  return { ssh, s, saved, chunks, type, run, tab, cut, again }
}

const skip = { skip: noTmux || (tooOld && '3.0보다 낮은 tmux'), timeout: 90_000 }

test(`열면 제어 모드 세션이 생긴다. TERM은 xterm-256color, 한글, 크기, 앱의 설정 (${tmuxVersion})`, skip, async (t) => {
  const { ssh, s, chunks, run, tab } = await start(t)
  const { id, mode } = await tab(100, 30)
  assert.deepEqual(mode, { kind: 'tmux', resumed: false })
  const [name] = ssh.sessions()
  assert.match(name!, SESSION_NAME)
  assert.match(ssh.tmux('show-options', '-v', '-t', name!, '@infradesk'), /^v1 pc=[0-9a-f]{32}\n$/)
  await run(id, 'echo "[$TERM|$TMUX|$LC_CTYPE$LANG]"; stty size; echo 한글😀; tput khome | od -c')
  assert.match(s.text(id), /\[xterm-256color\|\|[^\]]*UTF-8[^\]]*\]/)
  assert.match(s.text(id), /30 100/)
  assert.ok(s.text(id).includes('한글😀'))
  s.terminals.resize(OWNER, id, 120, 40)
  await sleep(1000)
  await run(id, 'stty size')
  assert.match(s.text(id), /40 120/)
  // 화면에 찍는 \ooo는 글자 그대로다 (두 번 풀지 않는다)
  await run(id, "printf '%s\\n' 'lit \\012 \\134 end'")
  assert.ok((await draw(chunks(id), 120, 40)).lines.includes('lit \\012 \\134 end'), s.text(id))
  assert.ok((await draw(chunks(id), 120, 40)).text.includes('한글😀'))
  // xterm.js와 같은 terminfo: Home은 ESC O H, 강조(less·man)는 기울임이 아닌 반전
  await run(id, 'tput khome | od -An -tx1; tput smso | od -An -tx1')
  assert.match(s.text(id), /1b\s+4f\s+48/)
  assert.match(s.text(id), /1b\s+5b\s+37\s+6d/)
  // 셸 안의 tmux는 사용자의 기본 소켓을 본다
  await run(id, 'tmux ls >/dev/null 2>&1 || echo NO-DEFAULT-"SERVER"')
  assert.ok(s.text(id).includes('NO-DEFAULT-SERVER'))
})

test('200KB를 붙여 넣어도 바이트 그대로 가고 tmux의 명령이 되지 않는다', skip, async (t) => {
  const { ssh, s, type, run, tab } = await start(t)
  const { id } = await tab()
  const nasty = `; kill-server #{x} "' \\ 한글 %end 1 1 1\n`
  const text = nasty.repeat(Math.ceil(200_000 / Buffer.byteLength(nasty)))
  type(id, `stty -icanon -echo; head -c ${Buffer.byteLength(text)} > pasted; stty sane; echo "PASTE""D"\r`)
  await sleep(500)
  type(id, text.replace(/\n/g, '\r'))
  await s.shows(id, 'PASTED', 30_000)
  const { readFileSync } = await import('node:fs')
  assert.equal(readFileSync(`${ssh.home}/pasted`, 'utf8'), text)
  assert.equal(ssh.sessions().length, 1)
  await run(id, 'echo alive')
})

test('seq 200000이 하나도 빠지지 않는다', skip, async (t) => {
  const { chunks, run, tab } = await start(t, old ? { tmuxLimits: { dropBytes: 1e9 } } : {})
  const { id } = await tab()
  await run(id, 'clear; seq 200000', 60_000)
  const numbers = (await draw(chunks(id))).lines.filter((line) => /^\d+$/.test(line)).map(Number)
  assert.equal(numbers.length, 200_000)
  assert.ok(numbers.every((n, i) => n === i + 1))
})

test('yes 중에도 ^C가 곧 먹는다', skip, async (t) => {
  const { s, type, run, tab } = await start(t)
  const { id } = await tab()
  type(id, 'yes\r')
  await sleep(1500)
  const began = performance.now()
  type(id, '\x03')
  await run(id, 'echo stopped')
  t.diagnostic(`^C 뒤 ${Math.round(performance.now() - began)}ms, 다시 채움 ${s.refills.length}번`)
  assert.ok(performance.now() - began < 5000)
})

test('끊고 다시 붙으면 기록이 빠짐도 겹침도 없이 이어진다. 출력 중에도', skip, async (t) => {
  const { ssh, s, chunks, type, run, tab, cut, again } = await start(t)
  const { id } = await tab()
  const [name] = ssh.sessions()
  await run(id, 'clear; seq 300')
  type(id, 'i=300; while [ $i -lt 900 ]; do i=$((i+1)); echo $i; sleep 0.005; done; echo "DO""NE"\r')
  await sleep(500)
  await cut(id)
  await sleep(500)
  assert.deepEqual(ssh.sessions(), [name])
  assert.deepEqual(await again(id), { kind: 'tmux', resumed: true })
  await s.shows(id, 'DONE', 30_000)
  assert.deepEqual(s.refills, [id])
  const numbers = (await draw(chunks(id))).lines.filter((line) => /^\d+$/.test(line)).map(Number)
  assert.deepEqual(numbers, Array.from({ length: 900 }, (_, i) => i + 1))
})

test('설정에서 tmux를 꺼도 세션이 있는 탭은 자기 세션에 붙고, 새 탭만 일반 셸이다', skip, async (t) => {
  let on = true
  const { ssh, s, run, tab, cut, again } = await start(t, { tmux: () => on })
  const { id } = await tab()
  await run(id, 'echo kept')
  const [name] = ssh.sessions()
  await cut(id)
  on = false
  assert.deepEqual(await again(id), { kind: 'tmux', resumed: true })
  await s.shows(id, 'kept')
  assert.deepEqual(ssh.sessions(), [name])
  const fresh = s.terminals.create(OWNER, s.data.servers.list()[0]!.id, 80, 24)!
  assert.deepEqual(await s.terminals.start(OWNER, fresh.id), { ok: true, mode: { kind: 'shell', why: 'off' } })
})

for (const [name, broken] of [
  ['붙기가 안 됨', 'exit 1'],
  ['판이 낮아짐', '[ "$1" = -V ] && { echo tmux 2.7; exit; }; exit 1']
] as const) {
  test(`세션이 있는 탭은 다시 붙지 못해도 일반 셸로 열지 않고, 또 해 볼 수 있다. ${name}`, skip, async (t) => {
    const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
    const dir = mkdtempSync('/tmp/idt-swap-')
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(`${dir}/tmux`, `#!/bin/sh\nif [ -e ${dir}/broken ]; then ${broken}; fi\nexec ${tmuxPath} "$@"\n`)
    chmodSync(`${dir}/tmux`, 0o755)
    const { ssh, s, run, tab, cut, again } = await start(t, {}, { path: `${dir}:/usr/bin:/bin` })
    const { id } = await tab()
    await run(id, 'echo kept')
    const sessions = ssh.sessions()
    await cut(id)
    writeFileSync(`${dir}/broken`, '')
    assert.deepEqual(await s.terminals.start(OWNER, id), { ok: false, reason: 'refused' })
    assert.equal(s.text(id), '')
    assert.ok(!ssh.commands.some((command) => command.includes('kill-session')))
    rmSync(`${dir}/broken`)
    assert.deepEqual(ssh.sessions(), sessions)
    assert.deepEqual(await again(id), { kind: 'tmux', resumed: true })
    await s.shows(id, 'kept')
    await run(id, 'echo again')
    // 다시 붙지 못한 탭을 ×하면 일반 셸이 아니라 그 세션의 탭을 닫는 것이다
    await cut(id)
    writeFileSync(`${dir}/broken`, '')
    assert.deepEqual(await s.terminals.start(OWNER, id), { ok: false, reason: 'refused' })
    s.terminals.close(OWNER, id)
    await sleep(100)
    assert.deepEqual(s.data.terminal.pendingEnds(s.data.servers.list()[0]!.id), sessions)
  })
}

test('다시 채울 기록이 상한을 넘으면 줄여서 채우고 붙어 있는다', skip, async (t) => {
  const { s, chunks, run, tab, cut, again } = await start(t, { tmuxLimits: { replyMaxBytes: 60_000, dropBytes: 1e9 } })
  const { id } = await tab()
  // 줄마다 색이 달라 판에 상관없이 한 줄이 20byte 남짓이다. 5000줄은 60KB를 넘고 1000줄은 넘지 않는다
  await run(id, 'clear; i=0; while [ $i -lt 5000 ]; do i=$((i+1)); printf "\\033[38;2;1;2;%dmL%d\\033[0m\\n" $((i%200)) $i; done', 60_000)
  await cut(id)
  assert.deepEqual(await again(id), { kind: 'tmux', resumed: true })
  await run(id, 'echo after', 30_000)
  const numbers = (await draw(chunks(id))).lines.filter((line) => /^L\d+$/.test(line)).map((line) => Number(line.slice(1)))
  assert.equal(numbers.at(-1), 5000)
  assert.ok(numbers.length > 500 && numbers.length < 1100, `${numbers.length}`)
  assert.equal(s.ends.size, 0)
})

test('한 줄이 상한을 넘게 이어진 기록이 있어도 붙는다', skip, async (t) => {
  const { s, chunks, run, tab, cut, again } = await start(t, { tmuxLimits: { lineMaxBytes: 32 * 1024, dropBytes: 1e9 } })
  const { id } = await tab()
  // 줄바꿈 없는 100KB 한 줄 뒤에 짧은 줄 200개
  await run(id, "clear; head -c 100000 /dev/zero | tr '\\0' x; echo; seq 200", 60_000)
  await cut(id)
  assert.deepEqual(await again(id), { kind: 'tmux', resumed: true })
  await run(id, 'echo after', 30_000)
  const lines = (await draw(chunks(id))).lines
  assert.ok(lines.includes('200'), lines.slice(-30).join('\n'))
  assert.equal(s.ends.size, 0)
})

test('친 비밀번호가 tmux의 기록·목록·버퍼·환경 어디에도 남지 않는다', skip, async (t) => {
  const { ssh, s, type, run, tab } = await start(t)
  const { id } = await tab()
  const secret = 'hunter2-FAKE'
  const hex = [...Buffer.from(secret)].map((byte) => byte.toString(16)).join(' ')
  // sudo처럼 되울리지 않는 물음
  type(id, 'stty -echo; read x; stty echo\r')
  await sleep(300)
  type(id, `${secret}\r`)
  await run(id, 'echo read ${#x}')
  await s.shows(id, `read ${secret.length}`)
  const [name] = ssh.sessions()
  const kept = (): string =>
    [['show-messages'], ['show-messages', '-J', '-T'], ['list-clients', '-F', '#{client_name} #{client_activity}'], ['list-buffers'], ['show-environment', '-g'], ['show-environment', '-t', `=${name}:`], ['capture-pane', '-p', '-t', `=${name}:`]]
      .map((args) => ssh.tmux(...args))
      .join('\n')
  assert.ok(!kept().includes(secret) && !kept().includes(hex), kept())
  // 다시 붙는 동안의 것도
  s.terminals.closeOwner(OWNER)
  await sleep(300)
  assert.ok(!kept().includes(secret) && !kept().includes(hex), kept())
})

test('이름이 그렇게 시작하는 다른 세션은 끝내지 않는다', skip, async (t) => {
  const { ssh, s, saved, tab, cut } = await start(t)
  const a = await tab()
  const [name] = ssh.sessions()
  await cut(a.id)
  ssh.tmux('kill-session', '-t', `=${name}`)
  ssh.tmux('new-session', '-d', '-s', `${name}-mine`, 'sleep 60')
  s.terminals.close(OWNER, a.id)
  await sleep(100)
  await tab()
  await until(() => s.data.terminal.pendingEnds(saved.id).length === 0, '적은 것 지움')
  assert.ok(ssh.sessions().includes(`${name}-mine`), `${ssh.sessions()}`)
})

test('새 탭을 여는 중에 ×해도 세션이 남지 않는다', skip, async (t) => {
  const { ssh, s, saved } = await start(t)
  for (const ms of [0, 30, 60, 120, 250]) {
    const info = s.terminals.create(OWNER, saved.id, 80, 24)!
    const opening = s.terminals.start(OWNER, info.id)
    await sleep(ms)
    s.terminals.close(OWNER, info.id)
    await opening
  }
  await sleep(500)
  // 끝내지 못한 것은 적혀 있어야 한다
  const left = ssh.sessions().filter((name) => !s.data.terminal.pendingEnds(saved.id).includes(name))
  assert.deepEqual(left, [])
})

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

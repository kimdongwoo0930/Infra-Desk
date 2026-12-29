// tmux로 여는 터미널(열기, 입력과 출력, 다시 붙기): 진짜 tmux와 127.0.0.1의 SSH 서버. 없으면 건너뛴다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { SESSION_NAME } from '../../src/main/commands/terminal/tmux'
import { OWNER } from '../helpers/terminal'
import { draw, tmuxPath, tmuxVersion, until } from '../helpers/tmux'
import { skip, start } from '../helpers/tmux-screen'
import { fakeCommand } from '../helpers/fake-command'

const old = /^tmux (2\.|3\.[01])/.test(tmuxVersion)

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
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const dir = mkdtempSync('/tmp/idt-swap-')
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    fakeCommand(`${dir}/tmux`, `if [ -e ${dir}/broken ]; then ${broken}; fi\nexec ${tmuxPath} "$@"\n`)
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

test('새 세션을 만드는 명령의 답이 오기 전에 탭을 닫으면, 남은 세션을 끝낼 것으로 적는다', skip, async (t) => {
  const { ssh, s, saved } = await start(t, {}, { unanswered: (command) => command.includes('new-session') })
  const info = s.terminals.create(OWNER, saved.id, 80, 24)!
  const opening = s.terminals.start(OWNER, info.id)
  await until(() => ssh.sessions().length === 1, '서버에 세션')
  s.terminals.close(OWNER, info.id)
  await opening
  await until(() => s.data.terminal.pendingEnds(saved.id).includes(ssh.sessions()[0]!), '적음')
  assert.equal(s.recorded.find((entry) => entry.command.includes('new-session'))?.result, 'lost')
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

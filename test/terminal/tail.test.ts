// [터미널에서 tail -f]: 새 셸이 줄 편집을 켰다고 알리면 명령을 붙여넣기 묶음으로 한 번 넣고 실행하지 않는다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { tailCommand } from '../../src/main/commands/terminal/common/tail'
import { pasteKeys } from '../../src/main/commands/terminal/tmux'
import { typedQuoted } from '../../src/main/commands/quote'
import { createTyping } from '../../src/main/ssh/terminal/typing'
import { createTerminalHandlers } from '../../src/main/ipc/terminalHandlers'
import { runsWhenTyped } from '../../src/shared/rules/path'
import { tempDir } from '../helpers/temp'
import { OWNER, realShell, screen, shellServer, type ShellSeen } from '../helpers/terminal'
import { noTmux, tmuxPath, tmuxServer, until } from '../helpers/tmux'

const skip = process.platform === 'win32'
const LABEL = 'tail -f 명령 입력'
const ON = '\x1b[?2004h'

// 시험마다 서버, 셸, 임시 폴더, tmux 소켓이 따로라 나란히 돈다. 기다림이 대부분이다
describe('tail -f 명령 넣기', { concurrency: 4 }, () => {
  test('명령은 경로를 셸의 글자로 옮기고, 관리자 것은 sudo를 붙인다', () => {
    assert.equal(tailCommand("/var/log/it's $(x).log", false), "tail -f '/var/log/it'\\''s $(x).log'")
    assert.equal(tailCommand('/a\\b!c', true), "sudo tail -f '/a'\\\\'b'\\!'c'")
    // ESC와 C1이 든 경로는 묶음을 닫을 수 있어서 넣지 않는다
    for (const bad of ['/a\nb', '/a\rb', '/a\tb', '/a\x1b[201~b', '/a\x9b201~b', '/a\x7fb', '/a\u2028b']) assert.ok(runsWhenTyped(bad), JSON.stringify(bad))
    assert.ok(!runsWhenTyped("/한글 it's.log"))
    assert.equal(pasteKeys('ls'), '\x05\x15\x1b[200~ls\x1b[201~')
  })

  /** 사용자의 셸마다 따옴표를 읽는 법이 다르다. fish는 있으면 */
  const QUOTING_SHELLS = ['/bin/bash', '/bin/zsh', '/bin/dash', '/bin/ksh', '/bin/tcsh', '/opt/homebrew/bin/fish', '/usr/bin/fish']

  test('따옴표, 역슬래시, 느낌표가 든 이름이 어느 셸에서나 글자 그대로다', { skip }, (t) => {
    const names = ["a'b", 'a\\b', 'a!b', "x\\';touch PWN;'"]
    const found = QUOTING_SHELLS.filter((shell) => existsSync(shell))
    assert.ok(found.length >= 2, String(found))
    for (const shell of found) {
      const home = tempDir()
      // 대화형으로 읽혀야 csh의 !가 드러난다. 표준 입력은 파일로 준다: Node가 input으로 주는 소켓은 fish가 읽지 못한다
      writeFileSync(join(home, 'input'), names.map((name, i) => `printf %s ${typedQuoted(name)} > out${i}\n`).join(''))
      const input = openSync(join(home, 'input'), 'r')
      const flags = shell.endsWith('sh') && /zsh|csh/.test(shell) ? ['-f', '-i'] : shell.endsWith('bash') ? ['--norc', '--noprofile', '-i'] : ['-i']
      const ran = spawnSync(shell, flags, { stdio: [input, 'pipe', 'pipe'], cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin', TERM: 'dumb' }, timeout: 20_000, encoding: 'utf8' })
      closeSync(input)
      assert.equal(ran.status, 0, `${shell}: ${ran.stderr}`)
      assert.deepEqual(names.map((_, i) => readFileSync(join(home, `out${i}`), 'utf8')), names, shell)
      assert.ok(!existsSync(join(home, 'PWN')), shell)
    }
    t.diagnostic(found.join(' '))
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

  test('줄 편집을 켰다고 알린 뒤에만 넣고, 끝까지 알리지 않으면 그만둔다', async () => {
    const limits = { readyQuietMs: 30, maxMs: 500 }
    const run = async (chunks: string[]): Promise<string> => {
      const did: string[] = []
      const typing = createTyping(() => did.push('type'), () => did.push('give up'), limits)
      for (const chunk of chunks) typing.saw(Buffer.from(chunk))
      await sleep(700)
      typing.stop()
      return did.join()
    }
    const cases: Promise<void>[] = []
    const check = (chunks: string[], expected: string, message?: string): void => void cases.push(run(chunks).then((did) => assert.equal(did, expected, message ?? JSON.stringify(chunks))))
    check(['motd\r\n', `$ ${ON}`], 'type')
    // 조각의 경계에 걸쳐 온 것
    check(['$ \x1b[?20', '04h'], 'type')
    check([...ON], 'type')
    check(['Ignore [y]/[n]? '], 'give up')
    check([], 'give up')
    // 켠 뒤에 끈 것(로그인 중의 물음이 줄 편집을 쓰고 끝났다)
    check([ON, 'answer? ', '\x1b[?2004l\r\nrunning'], 'give up')
    check([`${ON}x\x1b[?2004l`], 'give up')
    check([`\x1b[?2004l${ON}`], 'type')
    // 전체 화면이 켜진 동안은 알려도 넣지 않는다. 끄면 다시 보통대로
    for (const mode of ['1049', '1047', '47']) {
      const [h, l] = [`\x1b[?${mode}h`, `\x1b[?${mode}l`]
      check([h, ON], 'give up', mode)
      check([ON, h], 'give up', mode)
      check([...h, ...ON], 'give up', mode)
      check([`${h}${ON}vim${l}`], 'type', mode)
      check([h, ON, ...l], 'type', mode)
      // 껐다가 다시 켠 것
      check([`${h}${l}${h}${ON}`], 'give up', mode)
    }
    await Promise.all(cases)
    let typed = 0
    createTyping(() => typed++, () => typed++, limits).stop()
    const blind = createTyping(() => typed++, () => {}, limits)
    blind.distrust()
    blind.saw(Buffer.from(ON))
    await sleep(700)
    assert.equal(typed, 0)
  })

  /** 셸 흉내. 처음에 greeting을 찍고 받은 것을 모은다 */
  async function pretend(t: TestContext, greeting: string) {
    const got: string[] = []
    const run = ({ channel }: ShellSeen): void => {
      channel.write(greeting)
      channel.on('data', (data: Buffer) => void got.push(data.toString()))
    }
    const ssh = await shellServer(t, { run })
    const s = screen(t, [ssh.port], { settleMs: 100, typing: { readyQuietMs: 100, maxMs: 1200 } })
    const server = await s.add(ssh.port)
    const info = s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!
    s.terminals.typeWhenOpen(OWNER, info.id, "tail -f '/a'", LABEL)
    assert.ok((await s.terminals.start(OWNER, info.id)).ok)
    return { ...s, id: info.id, got: () => got.join('') }
  }

  test('로그인 중의 물음에는 아무것도 넣지 않고 알린 뒤, 탭은 그대로 둔다', async (t) => {
    const s = await pretend(t, 'zsh compinit: insecure directories.\r\nIgnore and continue [y] or abort [n]? ')
    await until(() => s.untyped.length === 1, '알림', 10_000)
    assert.deepEqual([s.untyped, s.got(), s.ends.size], [[s.id], '', 0])
    s.terminals.write(OWNER, s.id, 'y')
    await until(() => s.got() === 'y', '친 글')
  })

  test('넣지 못한 알림에는 보이는 ASCII뿐인 명령만 복사할 수 있게 싣는다', async (t) => {
    const s = await pretend(t, 'answer? ')
    const handlers = createTerminalHandlers(s.terminals, OWNER)
    const server = s.data.servers.list()[0]!
    await until(() => s.untyped.length === 1, '알림', 10_000)
    const cases = [
      { path: "/var/log/it's ~a.log", admin: true, copy: true },
      { path: '/var/log/한글.log', admin: false, copy: false },
      { path: '/var/log/x\u{80000}.log', admin: false, copy: false }
    ]
    for (const [i, { path, admin, copy }] of cases.entries()) {
      const info = handlers.create(server.id, 80, 24, { tab: i + 2, tail: { path, admin } }) as { id: string }
      assert.ok((await s.terminals.start(OWNER, info.id)).ok)
      await until(() => s.untyped.includes(info.id), '알림', 10_000)
      assert.equal(s.copyable.at(-1), copy ? tailCommand(path, admin) : undefined, path)
    }
  })

  test('알린 셸에는 묶음으로 한 번 넣는다', async (t) => {
    const s = await pretend(t, `$ ${ON}`)
    await until(() => s.got() !== '', '넣음', 10_000)
    await sleep(1500)
    assert.deepEqual([s.got(), s.untyped], [pasteKeys("tail -f '/a'"), []])
  })

  test('서버의 시작 파일이 켠 tmux 안에는 넣지 않고 알린다', { skip: skip || noTmux, timeout: 90_000 }, async (t) => {
    // 바깥 tmux는 줄 편집을 켰다고 알리지만, 안의 옛 bash는 묶음 표시 없이 받는다
    let socket = ''
    // 임시 폴더를 지우는 것보다 먼저 걸어야 한다. 소켓이 지워지면 tmux를 끌 수 없고 시험이 끝나지 않는다
    t.after(() => void spawnSync(tmuxPath!, ['-S', socket, 'kill-server']))
    const home = tempDir()
    socket = join(home, 's')
    const login = join(home, 'login')
    writeFileSync(login, `#!/bin/sh\nexport TERM=xterm-256color\nexec '${tmuxPath}' -S '${socket}' -f /dev/null new-session "exec /bin/bash --norc --noprofile -i"\n`, { mode: 0o755 })
    const ssh = await shellServer(t, { run: realShell('C', true, undefined, login) })
    const s = screen(t, [ssh.port], { settleMs: 100, typing: { readyQuietMs: 200, maxMs: 5000 } })
    const server = await s.add(ssh.port)
    const info = createTerminalHandlers(s.terminals, OWNER).create(server.id, 200, 24, { tab: 1, tail: { path: '/var/log/a.log', admin: false } }) as { id: string }
    assert.ok((await s.terminals.start(OWNER, info.id)).ok)
    await until(() => s.untyped.includes(info.id), '알림', 20_000)
    assert.ok(s.text(info.id).includes(ON), '바깥 tmux는 알렸다')
    assert.deepEqual(s.recorded.filter((entry) => entry.label === LABEL), [])
  })

  test('기다리는 동안 사용자가 치면 넣지도 알리지도 않는다. xterm이 저절로 보내는 답은 친 것이 아니다', async (t) => {
    const typed = await pretend(t, 'password? ')
    typed.terminals.write(OWNER, typed.id, 's')
    const answered = await pretend(t, 'query ')
    for (const reply of ['\x1b[I', '\x1b[?1;2c', '\x1b[24;1R']) answered.terminals.write(OWNER, answered.id, reply)
    await until(() => answered.untyped.length === 1, '알림', 10_000)
    await sleep(300)
    assert.deepEqual([typed.got(), typed.untyped], ['s', []])
  })

  /** 셸이 /bin/sh가 아니라 그것이다. announces: 묶음을 받는다고 알리는 셸 */
  const SHELLS = [
    { shell: '/bin/bash', announces: process.platform !== 'darwin' },
    { shell: '/opt/homebrew/bin/bash', announces: true },
    { shell: '/bin/zsh', announces: true }
  ].filter(({ shell }) => existsSync(shell))
  const LOCALES = [['로캘 없이', ''], ['LANG=C', 'C'], ['UTF-8', 'en_US.UTF-8']] as const

  for (const { shell, announces } of SHELLS) {
    for (const tmux of [false, true]) {
      for (const [what, lang] of LOCALES) {
        test(`${shell} ${tmux ? 'tmux' : '일반 셸'} ${what}: 이름이 Enter 없이 돌지 않는다`, { skip: skip || (tmux && noTmux), timeout: 90_000 }, async (t) => {
          const dir = tempDir()
          const mark = join(tempDir(), 'PWN')
          // 이름의 빗금은 폴더가 된다. C 로캘의 bash 3.2는 이 바이트들을 ESC와 글쇠로 읽는다
          const attack = `${dir}/x\u{80000}#touch ${mark};\u2C63.log`
          const comment = `${dir}/y#touch ${mark};\u2C63.log`
          const korean = `${dir}/한글 기록.log`
          const paths = [attack, comment, korean]
          // 맥의 파일 시스템은 아직 정해지지 않은 글자(U+80000)가 든 이름을 만들 수 없다. 리눅스 서버에는 있을 수 있다
          const made = paths.map((path, i) => {
            try {
              mkdirSync(dirname(path), { recursive: true })
              writeFileSync(path, `SHOWN-${i}\n`)
              return true
            } catch (error) {
              if (i !== 0 || process.platform !== 'darwin') throw error
              return false
            }
          })
          const ssh = tmux ? await tmuxServer(t, { shell, lang }) : await shellServer(t, { run: realShell(lang, true, undefined, shell) })
          const s = screen(t, [ssh.port], { tmux: () => tmux, settleMs: 100, typing: { readyQuietMs: 200, maxMs: announces ? 30_000 : 3000 } })
          const server = await s.add(ssh.port)
          const handlers = createTerminalHandlers(s.terminals, OWNER)
          for (const [i, path] of paths.entries()) {
            const info = handlers.create(server.id, 200, 24, { tab: i + 1, tail: { path, admin: false } }) as { id: string }
            assert.ok((await s.terminals.start(OWNER, info.id)).ok)
            const typed = () => s.recorded.filter((entry) => entry.label === LABEL)
            if (!announces) {
              await until(() => s.untyped.includes(info.id), '알림', 20_000)
              assert.deepEqual(typed(), [])
              assert.ok(!existsSync(mark))
              continue
            }
            await until(() => typed().length === i + 1, '넣음', 40_000)
            await sleep(700)
            assert.ok(!existsSync(mark), 'Enter 없이 돌았어요')
            assert.ok(!s.text(info.id).includes(`SHOWN-${i}\r`), s.text(info.id))
            assert.deepEqual(typed()[i] && [typed()[i]!.requester, typed()[i]!.risk, typed()[i]!.command], ['user', 'read', tailCommand(path, false)])
            s.terminals.write(OWNER, info.id, '\r')
            // 없는 파일은 tail이 그렇다고 말한다. 셸이 그 경로를 글자 그대로 받았다
            await s.shows(info.id, made[i] ? `SHOWN-${i}` : 'No such file', 20_000)
            await sleep(300)
            assert.ok(!existsSync(mark))
            s.terminals.write(OWNER, info.id, '\x03')
            assert.deepEqual(s.untyped, [])
          }
        })
      }
    }
  }
})

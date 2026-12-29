// [터미널에서 tail -f]가 진짜 리눅스의 셸에 넣는 글. 로그인 셸과 사용자 파일을 바꾸는 시험이라 버려지는 컨테이너에서만 돈다
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { typedQuoted } from '../../src/main/commands/quote'
import { tailCommand } from '../../src/main/commands/terminal/common/tail'
import { installKeys } from '../../src/main/commands/terminal/tmux'
import { createTerminalHandlers } from '../../src/main/ipc/terminalHandlers'
import { OWNER, screen } from '../helpers/terminal'
import { until } from '../helpers/pool'
import { CI, linux, put, quote, root, SERVER_HOSTKEY, SERVER_KEY, SERVER_PORT } from './at'

const skip = CI !== 'true' || !linux
const LABEL = 'tail -f 명령 입력'
const HOME = '/home/idplain'
const MARK = `${HOME}/PWN`
const FOLDER = '/srv/idr-typed'
/** C 로캘의 bash는 이 바이트들을 ESC와 글쇠로 읽는다. 묶음 없이 치면 Enter 없이 touch가 돌 수 있다 */
const ATTACK = `${FOLDER}/x\u{80000}#touch PWN;\u2C63.log`
const KOREAN = `${FOLDER}/한글 기록.log`

const marked = (): boolean => root(`[ -e ${MARK} ] && echo yes || true`) === 'yes\n'

async function opened(t: TestContext, maxMs: number) {
  const knownHosts = `[127.0.0.1]:${SERVER_PORT} ${SERVER_HOSTKEY}\n`
  const s = screen(t, [Number(SERVER_PORT)], { knownHosts, settleMs: 200, typing: { readyQuietMs: 300, maxMs } })
  const server = await s.save(s.draft(Number(SERVER_PORT), { user: 'idplain' }, { kind: 'key-path', path: SERVER_KEY! }))
  const handlers = createTerminalHandlers(s.terminals, OWNER)
  const tail = async (path: string, tab: number): Promise<string> => {
    const info = handlers.create(server.id, 200, 24, { tab, tail: { path, admin: false } }) as { id: string }
    const started = await s.terminals.start(OWNER, info.id)
    assert.ok(started.ok, JSON.stringify(started))
    return info.id
  }
  return { ...s, server, tail, typed: () => s.recorded.filter((entry) => entry.label === LABEL) }
}

/** idplain의 로그인 셸을 바꾸고 LANG=C로 둔다. 끝나면 되돌린다 */
function loginShell(t: TestContext, shell: string): void {
  const change = (to: string): void => void root(`sed -i 's#^\\(idplain:.*\\):[^:]*$#\\1:${to}#' /etc/passwd`)
  t.after(() => {
    change('/bin/sh')
    root(`rm -rf ${HOME}/.bash_profile ${MARK} ${FOLDER}`)
  })
  change(shell)
  put(`${HOME}/.bash_profile`, "export LANG=C\nunset LC_ALL LC_CTYPE\nPS1='P> '\n")
  root(`rm -rf ${MARK} ${FOLDER}; mkdir -p ${FOLDER}; chmod 755 ${FOLDER}`)
  for (const [i, path] of [ATTACK, KOREAN].entries()) put(path, `SHOWN-${i}\n`)
  root(`chmod 644 ${FOLDER}/*`)
}

test('bash, LANG=C: 공격 이름이 Enter 없이 돌지 않고, Enter를 누르면 그 파일이 보인다', { skip, timeout: 120_000 }, async (t) => {
  const bash = root('command -v bash || true').trim()
  if (!bash) return t.skip('bash가 없는 이미지')
  loginShell(t, bash)
  t.diagnostic(root('bash --version | head -1').trim())
  const s = await opened(t, 30_000)
  for (const [i, path] of [ATTACK, KOREAN].entries()) {
    const id = await s.tail(path, i + 1)
    await until(() => s.typed().length === i + 1, '넣음', 40_000)
    await sleep(1500)
    assert.ok(!marked(), 'Enter 없이 돌았어요')
    assert.ok(!s.text(id).includes(`SHOWN-${i}\r`), s.text(id))
    s.terminals.write(OWNER, id, '\r')
    await s.shows(id, `SHOWN-${i}`, 20_000)
    await sleep(500)
    assert.ok(!marked(), s.text(id))
    s.terminals.write(OWNER, id, '\x03')
  }
  // 견줌: 같은 글을 묶음 없이 치면 어떻게 되는지. 판에 따라 다를 수 있어 적어만 둔다
  const info = s.terminals.create(OWNER, s.server.id, 200, 24, undefined, 3)!
  assert.ok((await s.terminals.start(OWNER, info.id)).ok)
  await s.shows(info.id, 'P> ', 20_000)
  s.terminals.write(OWNER, info.id, installKeys(tailCommand(ATTACK, false)))
  await sleep(2000)
  t.diagnostic(`묶음 없이 치면: ${marked() ? 'Enter 없이 돈다' : '돌지 않는다'}`)
})

test('묶음을 켰다고 알리지 않는 셸(dash, ash)에는 넣지 않고 알린다', { skip, timeout: 60_000 }, async (t) => {
  // rocky와 fedora의 /bin/sh는 bash라 알린다
  const shell = root('if [ -x /bin/dash ]; then echo /bin/dash; elif [ -f /etc/alpine-release ]; then echo /bin/sh; fi').trim()
  if (!shell) return t.skip('dash도 ash도 없는 이미지')
  loginShell(t, shell)
  const s = await opened(t, 4000)
  const id = await s.tail(ATTACK, 1)
  await until(() => s.untyped.includes(id), '알림', 20_000)
  assert.deepEqual(s.typed(), [])
  assert.ok(!s.text(id).includes('tail -f'), s.text(id))
  assert.ok(!marked())
})

test('fish에서도 따옴표, 역슬래시, 느낌표가 든 이름이 글자 그대로다', { skip, timeout: 240_000 }, (t) => {
  root('command -v fish || { command -v apt-get && apt-get install -y -qq fish; } || { command -v dnf && dnf install -y -q fish; } || { command -v apk && apk add -q fish; } >/dev/null 2>&1 || true')
  if (!root('command -v fish || true').trim()) return t.skip('fish를 받을 수 없는 이미지')
  const names = ["a'b", 'a\\b', 'a!b', "x\\';touch PWN;'"]
  root('rm -rf /tmp/idr-fish; mkdir /tmp/idr-fish')
  for (const [i, name] of names.entries()) {
    root(`cd /tmp/idr-fish && HOME=/tmp/idr-fish fish -c ${quote(`printf %s ${typedQuoted(name)} > o${i}`)}`)
    assert.equal(root(`cat /tmp/idr-fish/o${i}`), name)
  }
  assert.equal(root('[ -e /tmp/idr-fish/PWN ] && echo yes || true'), '')
  root('rm -rf /tmp/idr-fish')
})

// [tmux 설치]: 무엇을 권하는지(가짜 조회 글), 그리고 가짜 apt-get·sudo로 처음부터 끝까지. 진짜 sudo와 brew는 돌리지 않는다
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import ssh2 from 'ssh2'
import { installKeys, parseProbe } from '../../src/main/commands/terminal/tmux'
import { tempDir } from '../helpers/temp'
import { feed, OWNER, screen, shellServer } from '../helpers/terminal'
import { noTmux, tmuxPath, tmuxServer, tmuxVersion, until } from '../helpers/tmux'
import { fakeCommand } from '../helpers/fake-command'
import { PASSWORD } from '../helpers/ssh-auth'

const planFor = (lines: string[]) => {
  const found = parseProbe(['@@infradesk:begin', ...lines, '@@infradesk:end', ''].join('\n'))
  assert.ok(found && !found.ok && found.why === 'missing')
  return found.install
}
const linux = (...lines: string[]) => planFor(['kernel=Linux', 'uid=1000', 'has=sudo', ...lines])

test('설치 관리자마다 정해 둔 명령. root는 sudo 없이, brew는 늘 sudo 없이', () => {
  assert.deepEqual(linux('has=apt-get', 'ID=ubuntu', 'VERSION_ID="24.04"'), { ok: true, manager: 'apt', command: 'sudo apt-get update && sudo apt-get install -y tmux' })
  assert.deepEqual(planFor(['kernel=Linux', 'uid=0', 'has=apt-get']), { ok: true, manager: 'apt', command: 'apt-get update && apt-get install -y tmux' })
  assert.deepEqual(linux('has=dnf', 'has=yum'), { ok: true, manager: 'dnf', command: 'sudo dnf install -y tmux' })
  assert.deepEqual(linux('has=yum'), { ok: true, manager: 'yum', command: 'sudo yum install -y tmux' })
  assert.deepEqual(linux('has=apk', 'ID=alpine'), { ok: true, manager: 'apk', command: 'sudo apk add -U tmux' })
  assert.deepEqual(planFor(['kernel=Darwin', 'uid=501', 'has=sudo', 'has=brew']), { ok: true, manager: 'brew', command: 'brew install tmux' })
})

test('권하지 않는 때: 설치 관리자가 없음, sudo가 없음, 설치해도 3.0보다 낮은 배포판', () => {
  assert.deepEqual(linux(), { ok: false, why: 'manager' })
  assert.deepEqual(linux('has=brew'), { ok: false, why: 'manager' })
  assert.deepEqual(planFor(['kernel=Darwin', 'uid=501', 'has=sudo']), { ok: false, why: 'manager' })
  assert.deepEqual(planFor(['kernel=Linux', 'uid=1000', 'has=apt-get']), { ok: false, why: 'sudo' })
  for (const os of [
    ['ID=ubuntu', 'VERSION_ID="18.04"'],
    ['ID=debian', 'VERSION_ID="10"'],
    ['ID=raspbian', 'VERSION_ID="9"'],
    ['ID="ol"', 'ID_LIKE="fedora"', 'VERSION_ID="8.10"'],
    ['ID="rocky"', 'ID_LIKE="rhel centos fedora"', 'VERSION_ID="8.9"'],
    ['ID="amzn"', 'ID_LIKE="centos rhel fedora"', 'VERSION_ID="2"'],
    ['ID="centos"', 'VERSION_ID="7"']
  ])
    assert.deepEqual(linux('has=apt-get', ...os), { ok: false, why: 'distro' }, os.join())
  for (const os of [
    ['ID=ubuntu', 'VERSION_ID="20.04"'],
    ['ID=debian', 'VERSION_ID="11"'],
    ['ID=debian'],
    ['ID="ol"', 'VERSION_ID="9.4"'],
    ['ID="amzn"', 'ID_LIKE="fedora"', 'VERSION_ID="2023"'],
    ['ID=fedora', 'VERSION_ID=8'],
    ['ID=something; reboot', 'VERSION_ID="$(reboot)"']
  ]) {
    const plan = linux('has=apt-get', ...os)
    assert.equal(plan.ok && plan.command, 'sudo apt-get update && sudo apt-get install -y tmux', os.join())
  }
})

/** 시스템 도구의 자리. 리눅스처럼 거기에 tmux가 있으면 tmux만 뺀 링크 폴더를 만들어 쓴다 */
function systemPath(dir: string): string {
  const usual = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
  if (!usual.some((from) => existsSync(`${from}/tmux`))) return usual.join(':')
  const links = `${dir}/system`
  mkdirSync(links)
  for (const from of usual) {
    for (const name of readdirSync(from)) {
      // /bin이 /usr/bin의 링크인 곳은 이름이 겹친다
      if (name !== 'tmux' && !existsSync(`${links}/${name}`)) symlinkSync(`${from}/${name}`, `${links}/${name}`)
    }
  }
  return links
}

/** 서버에 tmux가 없는 척: 가짜 apt-get·sudo·uname만 앞에 두고 brew의 자리는 뺀다 */
function fakeDistro(installed = tmuxPath!) {
  const dir = mkdtempSync('/tmp/idt-pkg-')
  const file = (name: string, text: string): void => void fakeCommand(`${dir}/${name}`, `${text}\n`)
  file('uname', 'echo Linux')
  file('sudo', `printf '[sudo] password: '; stty -echo; IFS= read -r pw; stty echo; echo; [ "$pw" = hunter2 ] || exit 1; exec "$@"`)
  file('apt-get', `echo "FAKE apt-get $*"; if [ "$1" = install ]; then ln -sf '${installed}' '${dir}/tmux'; fi`)
  return { dir, path: `${dir}:${systemPath(dir)}`, rewrite: (command: string) => command.replaceAll(':/opt/homebrew/bin:/usr/local/bin:/opt/local/bin', '') }
}

test(`가짜 apt-get·sudo로 끝까지: 입력하고, 비밀번호를 치고, 생긴 것을 알고, 같은 탭 번호로 tmux를 연다 (${tmuxVersion})`, { skip: noTmux || (/^tmux [12]\./.test(tmuxVersion) && '3.0보다 낮은 tmux'), timeout: 90_000 }, async (t) => {
  const fake = fakeDistro()
  t.after(() => rmSync(fake.dir, { recursive: true, force: true }))
  const ssh = await tmuxServer(t, { path: fake.path, rewrite: fake.rewrite })
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, install: { everyMs: 200, waitMs: 20_000 } })
  const server = await s.add(ssh.port)
  const open = async (tab: number) => {
    const info = s.terminals.create(OWNER, server.id, 80, 24, undefined, tab)!
    const result = await s.terminals.start(OWNER, info.id)
    assert.ok(result.ok)
    return { id: info.id, mode: result.mode }
  }
  const command = 'sudo apt-get update && sudo apt-get install -y tmux'
  const first = await open(1)
  assert.deepEqual(first.mode, { kind: 'shell', why: 'missing', install: { ok: true, manager: 'apt', command } })
  const other = await open(2)
  await s.shows(first.id, '$ ')
  // 진짜 sudo가 아닌 것을 먼저 확인한다
  s.terminals.write(OWNER, first.id, 'command -v sudo apt-get\r')
  await s.shows(first.id, `${fake.dir}/apt-get`)
  assert.ok(s.text(first.id).includes(`${fake.dir}/sudo`))

  // 치다 만 줄이 있고 커서가 가운데
  s.terminals.write(OWNER, first.id, 'echo half-typed\x1b[D\x1b[D\x1b[D')
  await sleep(200)
  assert.equal(s.terminals.install(OWNER + 1, first.id), false, '다른 창의 것은 받지 않는다')
  assert.equal(s.terminals.install(OWNER, first.id), true)
  // 입력만 한다. Enter는 사용자가 누른다
  await s.shows(first.id, 'install -y tmux')
  await sleep(300)
  assert.ok(!s.text(first.id).includes('[sudo] password: '), '실행되지 않았다')
  s.terminals.write(OWNER, first.id, '\r')
  await s.shows(first.id, '[sudo] password: ')
  await sleep(600)
  assert.equal(s.installs.length, 0, '아직 생기지 않았다')
  s.terminals.write(OWNER, first.id, 'hunter2\r')
  await s.shows(first.id, 'FAKE apt-get update')
  // 두 번째 sudo
  await until(() => s.text(first.id).split('[sudo] password: ').length > 2, '두 번째 비밀번호')
  s.terminals.write(OWNER, first.id, 'hunter2\r')
  await until(() => s.installs.length === 2, '설치한 것을 앎')
  assert.deepEqual(s.installs.sort((a, b) => a.id.localeCompare(b.id)), [first.id, other.id].sort().map((id) => ({ id, result: 'ready' })))
  // '생겼다'를 안 때 화면의 글은 아직 오는 중일 수 있다
  await s.shows(first.id, 'FAKE apt-get install -y tmux')
  assert.ok(!s.text(first.id).includes('half-typedsudo'))

  const logged = s.recorded.filter((entry) => entry.label === 'tmux 설치 명령 입력')
  assert.deepEqual(logged.map((entry) => [entry.requester, entry.risk, entry.command]), [['user', 'change', command]])
  assert.ok(!JSON.stringify(s.recorded).includes('hunter2'), '비밀번호는 기록에 없다')
  // 여러 번 물었어도 확인은 한 줄
  const checks = s.recorded.filter((entry) => entry.label.startsWith('tmux 설치 확인'))
  assert.equal(checks.length, 1)
  assert.equal(checks[0]!.requester, 'app')
  assert.ok(Number(/\((\d+)번\)/.exec(checks[0]!.label)?.[1]) > 1, checks[0]!.label)

  // [tmux로 다시 열기]: 새 것을 만들고 앞의 것을 닫은 뒤에 연다
  const next = s.terminals.create(OWNER, server.id, 80, 24, undefined, 1)!
  s.terminals.close(OWNER, first.id)
  assert.deepEqual(await s.terminals.start(OWNER, next.id), { ok: true, mode: { kind: 'tmux', resumed: false } })
  assert.ok(s.data.terminal.tabs(server.id).some((saved) => saved.no === 1 && saved.session))
  assert.equal(s.terminals.install(OWNER, next.id), false, 'tmux 탭에는 입력하지 않는다')
})

test('설치한 것이 3.0보다 낮으면 old, 설치하지 않았으면 때가 지난 뒤 그만 본다', { skip: noTmux, timeout: 60_000 }, async (t) => {
  const old = mkdtempSync('/tmp/idt-old-')
  fakeCommand(`${old}/tmux`, 'echo tmux 2.7\n')
  const fake = fakeDistro(`${old}/tmux`)
  t.after(() => [fake.dir, old].forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  const ssh = await tmuxServer(t, { path: fake.path, rewrite: fake.rewrite })
  const s = screen(t, [ssh.port], { tmux: () => true, settleMs: 100, install: { everyMs: 100, waitMs: 1000 } })
  const server = await s.add(ssh.port)
  const info = s.terminals.create(OWNER, server.id, 80, 24)!
  assert.ok((await s.terminals.start(OWNER, info.id)).ok)
  await s.shows(info.id, '$ ')

  assert.equal(s.terminals.install(OWNER, info.id), true)
  s.terminals.write(OWNER, info.id, '\r')
  await s.shows(info.id, '[sudo] password: ')
  s.terminals.write(OWNER, info.id, '\x03')
  await sleep(1500)
  const asked = ssh.commands.length
  await sleep(500)
  assert.equal(ssh.commands.length, asked, '그만 본다')
  assert.equal(s.installs.length, 0)
  const checked = () => s.recorded.filter((entry) => entry.label.startsWith('tmux 설치 확인')).length
  assert.equal(checked(), 1, '때가 지나 그만두면 한 줄')

  symlinkSync(`${old}/tmux`, `${fake.dir}/tmux`)
  assert.equal(s.terminals.install(OWNER, info.id), true)
  await until(() => s.installs.length === 1, '낮은 판')
  assert.equal(s.installs[0]!.result, 'old')
  assert.equal(checked(), 2)
  s.terminals.write(OWNER, info.id, '\x03')

  // 확인하는 중에 탭을 닫아도 남는다
  rmSync(`${fake.dir}/tmux`)
  assert.equal(s.terminals.install(OWNER, info.id), true)
  await sleep(400)
  s.terminals.close(OWNER, info.id)
  assert.equal(checked(), 3)
})

for (const shell of ['/bin/bash', '/bin/zsh']) {
  test(`입력하기 전의 Ctrl+E Ctrl+U가 치다 만 줄을 지운다: ${shell}`, { skip: process.platform === 'win32', timeout: 30_000 }, async (t) => {
    const bridge = fileURLToPath(new URL('../helpers/pty-bridge.py', import.meta.url))
    const child = spawn('python3', ['-I', bridge, '80', '24', tempDir(), 'en_US.UTF-8', '1', shell], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] })
    t.after(() => child.kill())
    let out = ''
    child.stdout!.on('data', (data) => (out += data))
    await sleep(700)
    child.stdin!.write('echo half typed\x1b[D\x1b[D\x1b[D\x1b[D')
    await sleep(300)
    child.stdin!.write('\x05\x15echo CLEAN"-LINE"\r')
    // bash 5.1부터는 명령 앞에 ESC[?2004l과 \r을 찍어서 줄바꿈 바로 뒤가 아니다
    await until(() => /[\r\n]CLEAN-LINE\r/.test(out), '지우고 넣은 명령')
    assert.ok(!/[\r\n]half/.test(out), out)
  })
}

for (const [shell, viMode] of [
  ['/bin/bash', 'set -o vi'],
  ['/bin/zsh', 'bindkey -v']
] as const) {
  test(`vi 모드에서 치다 만 줄이 남아도 아무것도 실행되지 않는다: ${shell}`, { skip: process.platform === 'win32' || !existsSync(shell), timeout: 30_000 }, async (t) => {
    const dir = tempDir()
    // 가짜만 부를 수 있는 PATH. 불리면 자국이 남는다
    for (const name of ['sudo', 'apt-get']) fakeCommand(`${dir}/${name}`, `: > '${dir}/RAN-${name}'\n`)
    const bridge = fileURLToPath(new URL('../helpers/pty-bridge.py', import.meta.url))
    const child = spawn('python3', ['-I', bridge, '80', '24', dir, 'en_US.UTF-8', '1', shell, dir], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] })
    t.after(() => child.kill())
    let out = ''
    child.stdout!.on('data', (data) => (out += data))
    await sleep(700)
    child.stdin!.write(`${viMode}\r`)
    await sleep(500)
    // 커서를 앞으로 옮겨 Ctrl+U가 뒤를 남기게
    child.stdin!.write(`: > ${dir}/HALF\x1b[D\x1b[D\x1b[D\x1b[D`)
    await sleep(500)
    child.stdin!.write(installKeys('sudo apt-get install -y tmux'))
    await sleep(1000)
    // 줄을 고쳐 그리는 글이 섞여서 화면의 글은 마지막 낱말만 본다
    // 뒤에 남은 글을 다시 그리는 것을 빼면 친 명령이 그대로 있다
    assert.ok(out.replaceAll('HALF\b\b\b\b', '').includes('tmux'), JSON.stringify(out))
    assert.deepEqual(readdirSync(dir).filter((name) => name === 'HALF' || name.startsWith('RAN-')), [])
  })
}

test('시험 서버: 명령이 먼저 끝나도 열린 채널 수는 정말 열린 수와 같다', { skip: process.platform === 'win32' }, async (t) => {
  const server = await shellServer(t, {
    exec: (command, channel) => {
      const child = spawn('/bin/sh', ['-c', command])
      feed(channel, child)
      child.stdout.pipe(channel, { end: false })
      channel.on('error', () => {})
      child.on('close', (code) => {
        channel.exit(code ?? 1)
        channel.end()
      })
    }
  })
  const client = new ssh2.Client()
  t.after(() => void client.end())
  await new Promise<void>((resolve, reject) => client.once('ready', resolve).once('error', reject).connect({ host: '127.0.0.1', port: server.port, username: 'u', password: PASSWORD }))
  for (let n = 0; n < 12; n++) {
    await new Promise<void>((resolve, reject) =>
      client.exec('exec <&-; true', (error, channel) => {
        if (error) return reject(error)
        channel.on('data', () => {}).on('close', () => resolve())
        channel.stderr.resume()
        // 명령이 끝난 뒤에야 온 입력과 EOF
        channel.once('exit', () => channel.end('late'))
      })
    )
  }
  const real = (client as unknown as { _chanMgr: { _count: number } })._chanMgr
  await until(() => real._count === 0 && server.counted() === 0, `채널이 남음: 정말 ${real._count}, 센 것 ${server.counted()}`)
})

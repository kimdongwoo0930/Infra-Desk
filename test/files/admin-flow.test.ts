// 관리자 권한으로 보고 저장하는 흐름. sftp-server를 sandbox-exec로 띄워 한 폴더만 못 보게 하고, 가짜 sudo가 띄운 것은
// 그 밖에서 돈다. 진짜 root 없이 "그냥은 거절, 관리자 통로로는 됨"이 된다. sandbox-exec가 있는 맥에서만
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fakeSudo, type SudoMode } from '../helpers/fake-sudo'
import { code, filesAt, ok, type FilesOptions } from '../helpers/files'
import { practiceSshd, skipSshd } from '../helpers/sftp-sshd'
import { tempDir } from '../helpers/temp'
import { fakeCommand } from '../helpers/fake-command'
import type { Result } from '../../src/shared/models/result'

const skip = skipSshd || process.platform !== 'darwin'
const PASSWORD = 'MARK-7f3a9c-sudo-pass'

/** sshd 앞에 서서 연결을 끊을 수 있게 한다 */
async function proxy(t: TestContext, port: number) {
  const open = new Set<Socket>()
  const listener = createServer((near) => {
    const far = connect(port, '127.0.0.1')
    for (const [from, to] of [[near, far], [far, near]] as const) {
      open.add(from)
      from.on('error', () => {}).on('close', () => to.destroy())
      from.pipe(to)
    }
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
  const cut = (): void => {
    for (const socket of open) socket.destroy()
    open.clear()
  }
  t.after(() => (cut(), listener.close()))
  return { port: (listener.address() as AddressInfo).port, cut }
}

const sleep = (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms))
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await sleep(20)
  assert.ok(done(), what)
}

async function practice(t: TestContext, { mode = 'password' as SudoMode, linux = true, held = false, ...options }: FilesOptions & { mode?: SudoMode; linux?: boolean; held?: boolean } = {}) {
  const root = realpathSync(tempDir())
  const vault = join(root, 'vault')
  mkdirSync(vault)
  const path = join(vault, 'conf')
  writeFileSync(path, 'port=80\n')
  const sudo = fakeSudo(mode, PASSWORD)
  const profile = join(root, 'deny.sb')
  writeFileSync(profile, `(version 1)(allow default)(deny file-read-data (subpath "${vault}"))(deny file-write* (subpath "${vault}"))`)
  // 맥의 보호로 보지 않게 리눅스인 척한다
  const bin = join(root, 'bin')
  mkdirSync(bin)
  fakeCommand(join(bin, 'uname'), 'echo Linux\n')
  const server = await practiceSshd(t, {
    subsystem: () => `/usr/bin/sandbox-exec -f ${profile} /usr/libexec/sftp-server`,
    path: () => `${linux ? `${bin}:` : ''}/usr/bin:/bin:/usr/sbin:/sbin`
  })
  const front = await proxy(t, server.port)
  const knownHosts = `[127.0.0.1]:${front.port} ${server.host.line}\n`
  // 비밀번호를 묻기 전에 머물게 하는 앞싸개. 가짜 sudo를 절대 경로로 부른다. hold가 있는 동안
  const wrapped = join(sudo.dir, 'sudo-held')
  if (held) {
    writeFileSync(wrapped, `#!/bin/sh\nd=\${0%/*}\ncase "$*" in "-k -n "*) ;; *) [ -e "$d/hold" ] && touch "$d/at"; while [ -e "$d/hold" ]; do /bin/sleep 0.03; done;; esac\nexec "$d/sudo" "$@"\n`)
    chmodSync(wrapped, 0o755)
  }
  const made = await filesAt(t, front.port, { knownHosts, sudo: held ? wrapped : sudo.path, ...options }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const id = made.saved.id
  return { ...made, id, root, vault, path, sudo, server, cut: front.cut, unlock: () => made.files.unlock(id, PASSWORD) }
}

/** dir 아래의 모든 파일 내용 */
const everything = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'))
    .join('\n')

test('거절되면 권한이 필요하다고 하고, 비밀번호를 받은 뒤에는 열고 저장한다. 비밀번호는 어디에도 남지 않는다', { skip }, async (t) => {
  const s = await practice(t)
  const denied = await s.files.list(s.id, s.vault)
  assert.deepEqual([code(denied), !denied.ok && denied.message], ['need-admin', '권한이 필요해요'])
  assert.equal(code(await s.files.read(s.id, s.path)), 'need-admin')
  assert.equal(ok(await s.files.sudoAsks(s.id)).password, true)
  ok(await s.unlock())
  assert.equal(ok(await s.files.list(s.id, s.vault)).admin, true)
  const file = ok(await s.files.read(s.id, s.path))
  assert.equal(file.admin, true)
  assert.equal(await s.files.check(s.id, s.path), 'same')
  // 관리자 권한으로 연 것은 그렇게 하겠다고 해야 저장한다
  assert.equal(code(await s.files.save(s.id, s.path, file.ticket, 'port=81\n')), 'need-admin')
  const saved = ok(await s.files.save(s.id, s.path, file.ticket, 'port=81\n', true))
  assert.equal(saved.kind, 'saved')
  assert.equal(readFileSync(s.path, 'utf8'), 'port=81\n')

  const temps = s.logged.flatMap((entry) => entry.command.match(/\/tmp\/infradesk-[0-9a-f]{24}/g) ?? [])
  assert.ok(temps.length > 0)
  assert.deepEqual(temps.filter((temp) => existsSync(temp)), [])
  // 비밀번호는 sudo의 표준 입력에만 갔다
  assert.ok(s.sudo.received().every((line) => line === PASSWORD))
  const seen = [JSON.stringify(s.logged), s.sudo.calls().join('\n'), everything(s.vault), everything(s.home), everything(s.server.dir).replace(/^$/, '')]
  for (const text of seen) assert.ok(!text.includes('MARK-7f3a9c'))
})

test('다른 사람이 고쳤으면 다툼, 지워졌으면 없어짐이고 새로 만들 수 있다', { skip }, async (t) => {
  const s = await practice(t)
  ok(await s.unlock())
  const file = ok(await s.files.read(s.id, s.path))
  writeFileSync(s.path, 'port=99\n')
  const conflict = ok(await s.files.save(s.id, s.path, file.ticket, 'port=81\n', true))
  assert.ok(conflict.kind === 'conflict' && conflict.current && 'text' in conflict.current && conflict.current.text.includes('99'), JSON.stringify(conflict))
  assert.equal(readFileSync(s.path, 'utf8'), 'port=99\n')
  rmSync(s.path)
  const gone = ok(await s.files.save(s.id, s.path, conflict.ticket, 'port=81\n', true))
  assert.ok(gone.kind === 'gone', JSON.stringify(gone))
  assert.equal(ok(await s.files.save(s.id, s.path, gone.ticket, 'port=81\n', true)).kind, 'saved')
  assert.equal(readFileSync(s.path, 'utf8'), 'port=81\n')
})

test('쉬는 통로는 닫고, 기억한 비밀번호로 묻지 않고 다시 연다. 잊은 뒤에는 다시 묻는다', { skip }, async (t) => {
  const s = await practice(t, { adminChannelIdleMs: 50 })
  ok(await s.unlock())
  ok(await s.files.list(s.id, s.vault))
  // 바쁜 컴퓨터에서는 위의 두 일 사이에도 통로가 닫힐 수 있다. 쉰 뒤에 한 번 더 보내는지만 본다
  const sent = s.sudo.received().length
  await sleep(300)
  assert.equal(ok(await s.files.list(s.id, s.vault)).admin, true)
  assert.equal(s.sudo.received().length, sent + 1)
  s.files.forgetAdmin()
  assert.equal(code(await s.files.list(s.id, s.vault)), 'need-admin')
})

test('비밀번호가 바뀌었으면 지우고 다시 묻는다. 두 번 보내지 않는다', { skip }, async (t) => {
  const s = await practice(t, { adminChannelIdleMs: 50 })
  ok(await s.unlock())
  const sent = s.sudo.received().length
  writeFileSync(join(s.sudo.path, '..', 'password'), 'changed\n')
  await sleep(300)
  assert.equal(code(await s.files.list(s.id, s.vault)), 'need-admin')
  assert.equal(s.files.remembersAdmin(s.id), false)
  assert.equal(s.sudo.received().length, sent + 1)
})

test('묻지 않는 sudo면 바로 열고 저장한다', { skip }, async (t) => {
  const s = await practice(t, { mode: 'nopasswd' })
  assert.equal(ok(await s.files.list(s.id, s.vault)).admin, true)
  const file = ok(await s.files.read(s.id, s.path))
  assert.equal(ok(await s.files.save(s.id, s.path, file.ticket, 'port=81\n', true)).kind, 'saved')
  assert.equal(readFileSync(s.path, 'utf8'), 'port=81\n')
  assert.equal(s.files.remembersAdmin(s.id), false)
})

test('맥에서 내 것이고 권한이 있는데 거절되면 맥의 보호다. 비밀번호를 묻지 않는다', { skip }, async (t) => {
  const s = await practice(t, { linux: false })
  const result = await s.files.list(s.id, s.vault)
  assert.deepEqual([code(result), !result.ok && result.message], ['mac-protected', '맥이 이 폴더를 보호하고 있어요'])
  assert.ok(s.sudo.calls().every((call) => call.startsWith('-k -n ')))
})

test('sudo가 없으면 권한 없음이다', { skip }, async (t) => {
  const s = await practice(t, { sudo: '/nonexistent/infradesk-test-sudo' })
  assert.equal(code(await s.files.list(s.id, s.vault)), 'permission')
})

test('그냥 저장이 권한 없음이면 관리자 권한을 권한다', { skip }, async (t) => {
  const s = await practice(t)
  const open = join(s.root, 'readonly')
  writeFileSync(open, 'a\n')
  chmodSync(open, 0o400)
  const file = ok(await s.files.read(s.id, open))
  assert.equal(code(await s.files.save(s.id, open, file.ticket, 'b\n')), 'need-admin')
  assert.equal(statSync(open).mode & 0o777, 0o400)
})

/** /tmp의 임시 파일 가운데 이 내용이 든 것. 다른 시험도 /tmp를 같이 쓴다 */
const leftIn = (content: string): string[] =>
  readdirSync('/tmp').filter((name) => {
    if (!name.startsWith('infradesk-')) return false
    try {
      return readFileSync(`/tmp/${name}`, 'utf8') === content
    } catch {
      return false
    }
  })

async function opened(t: TestContext, options: Parameters<typeof practice>[1] = {}) {
  const s = await practice(t, options)
  ok(await s.unlock())
  const file = ok(await s.files.read(s.id, s.path))
  return { ...s, file, content: () => readFileSync(s.path, 'utf8') }
}

test('저장하는데 비밀번호가 바뀌어 있으면 한 번만 보내고 잊는다. 파일은 그대로다', { skip }, async (t) => {
  const s = await opened(t)
  writeFileSync(join(s.sudo.dir, 'password'), 'changed\n')
  assert.equal(code(await s.files.save(s.id, s.path, s.file.ticket, 'port=81\n', true)), 'need-admin')
  assert.deepEqual([s.files.remembersAdmin(s.id), s.sudo.received().length, s.content()], [false, 2, 'port=80\n'])
  assert.equal(ok(await s.files.sudoAsks(s.id)).password, true)
})

test('시작 표시 전에 끊기면 저장 글을 보내지 않아 파일이 그대로다. 남은 임시 파일은 통로가 열릴 때 지운다', { skip }, async (t) => {
  const s = await opened(t)
  const content = `cut-early ${s.root}\n`
  s.sudo.hook(`touch "$dir/reached"; sleep 1\n`)
  const saving = s.files.save(s.id, s.path, s.file.ticket, content, true)
  await until(() => existsSync(join(s.sudo.dir, 'reached')), '명령이 가지 않았어요')
  s.cut()
  const result = await saving
  assert.equal(code(result), 'disconnected', JSON.stringify(result))
  await sleep(1500)
  assert.equal(s.content(), 'port=80\n')
  assert.ok(leftIn(content).length > 0)
  s.sudo.hook('')
  ok(await s.files.list(s.id, s.vault))
  assert.deepEqual(leftIn(content), [])
})

test('저장 글을 보낸 뒤에 끊기면 모른다고 하고, 다시 볼 때 저장된 것으로 안다', { skip }, async (t) => {
  const s = await opened(t)
  const content = `cut-late ${s.root}\n`
  // 시작 표시(45바이트)만 넘기고 그 뒤의 말은 붙잡는다
  s.sudo.hook(`"$@" | { dd bs=1 count=45 2>/dev/null; sleep 2; cat; }; exit\n`)
  const saving = s.files.save(s.id, s.path, s.file.ticket, content, true)
  await until(() => s.content() === content, '저장 글이 돌지 않았어요')
  s.cut()
  const result = await saving
  assert.equal(code(result), 'unknown', JSON.stringify(result))
  s.sudo.hook('')
  assert.equal((await s.files.settle(s.id, s.path))?.kind, 'saved')
  // sudo의 인자(ps, sudo 기록)에는 경로와 내용의 합계가 없다
  const calls = s.sudo.calls().join('\n')
  assert.ok(!calls.includes(s.path) && !calls.includes('cksum') && !calls.includes('infradesk-0'), calls)
})

test('답이 늦어 시간이 지나도 모른다고 한다', { skip }, async (t) => {
  const s = await opened(t, { copyMs: 800 })
  s.sudo.hook(`"$@" | { dd bs=1 count=45 2>/dev/null; sleep 2; cat; }; exit\n`)
  assert.equal(code(await s.files.save(s.id, s.path, s.file.ticket, 'port=82\n', true)), 'unknown')
  assert.equal(s.content(), 'port=82\n')
})

test('확인하는 중에 그만두면 맞는 비밀번호여도 기억하지 않는다', { skip }, async (t) => {
  const s = await practice(t)
  s.sudo.hook(`touch "$dir/reached"; sleep 1\n`)
  const asking = s.unlock()
  await until(() => existsSync(join(s.sudo.dir, 'reached')), 'sudo가 불리지 않았어요')
  s.files.unlockCancel(s.id)
  assert.equal(code(await asking), 'cancelled')
  assert.equal(s.files.remembersAdmin(s.id), false)
})

test('연결을 기다리는 동안 화면을 잠그면 비밀번호를 보내지 않는다', { skip }, async (t) => {
  const s = await practice(t)
  const asking = s.unlock()
  s.files.forgetAdmin()
  assert.equal(code(await asking), 'locked')
  assert.deepEqual([s.files.remembersAdmin(s.id), s.sudo.received()], [false, []])
})

test('sudo가 묻기 전에 잠그면 보내지 않고, 틀렸다고 하지 않는다', { skip }, async (t) => {
  const s = await practice(t, { held: true })
  writeFileSync(join(s.sudo.dir, 'hold'), '')
  const asking = s.unlock()
  await until(() => existsSync(join(s.sudo.dir, 'at')), 'sudo가 불리지 않았어요')
  s.files.forgetAdmin()
  rmSync(join(s.sudo.dir, 'hold'))
  const got = await asking
  assert.deepEqual([code(got), !got.ok && got.message], ['locked', '화면이 잠겨서 비밀번호를 쓰지 않았어요. 다시 넣어 주세요'])
  assert.deepEqual([s.files.remembersAdmin(s.id), s.sudo.received()], [false, []])
})

// 읽기만 하는 것은 그만둔다
for (const what of ['폴더 목록', '파일 열기'] as const) {
  for (const closed of [true, false]) {
    test(`관리자 ${what}: ${closed ? '통로를 여는 중에' : '통로가 열린 뒤에'} 잠그면 ${closed ? '비밀번호를 보내지 않고 필요하다고 한다' : '새로 묻는다'}`, { skip }, async (t) => {
      const s = await practice(t, { held: true, ...(closed && { adminChannelIdleMs: 50 }) })
      ok(await s.unlock())
      const run = (): Promise<Result<unknown>> => (what === '폴더 목록' ? s.files.list(s.id, s.vault) : s.files.read(s.id, s.path))
      if (closed) {
        await sleep(300)
        const sent = s.sudo.received().length
        writeFileSync(join(s.sudo.dir, 'hold'), '')
        const reading = run()
        await until(() => existsSync(join(s.sudo.dir, 'at')), 'sudo가 불리지 않았어요')
        s.files.forgetAdmin()
        rmSync(join(s.sudo.dir, 'hold'))
        const result = await reading
        assert.deepEqual([code(result), !result.ok && result.message], ['need-admin', '권한이 필요해요'])
        assert.equal(s.sudo.received().length, sent)
      } else {
        ok(await run())
        s.files.forgetAdmin()
        assert.equal(code(await run()), 'need-admin')
      }
      // 다시 풀고 누르면 평소처럼 된다
      ok(await s.unlock())
      ok(await run())
    })
  }
}

test('저장이 여는 통로를 같이 기다리던 목록은 잠그면 그만두고, 저장은 끝까지 한다', { skip }, async (t) => {
  for (const first of ['저장', '목록'] as const) {
    const s = await opened(t, { held: true, adminChannelIdleMs: 50 })
    await sleep(300)
    writeFileSync(join(s.sudo.dir, 'hold'), '')
    const save = () => s.files.save(s.id, s.path, s.file.ticket, 'port=81\n', true)
    const list = () => s.files.list(s.id, s.vault)
    const before = first === '저장' ? save() : list()
    await until(() => existsSync(join(s.sudo.dir, 'at')), 'sudo가 불리지 않았어요')
    const after = first === '저장' ? list() : save()
    await sleep(500)
    s.files.forgetAdmin()
    rmSync(join(s.sudo.dir, 'hold'))
    const [saved, listed] = first === '저장' ? [await before, await after] : [await after, await before]
    assert.equal((ok(saved as Awaited<ReturnType<typeof save>>) as { kind: string }).kind, 'saved', `${first} 먼저: ${JSON.stringify(saved)}`)
    assert.equal(code(listed), 'need-admin', `${first} 먼저`)
    assert.equal(s.files.remembersAdmin(s.id), false)
  }
})

// 잠그기 전에 시킨 저장은 끝까지 한다. 다만 비밀번호를 기억하지 않는다
for (const when of ['통로를 여는 중', '임시 파일을 쓰는 중', '덮는 글을 보내기 직전'] as const) {
  test(`관리자 저장: ${when}에 잠가도 끝까지 하고, 그 뒤에는 다시 묻는다`, { skip }, async (t) => {
    const opening = when === '통로를 여는 중'
    const s = await opened(t, { held: true, ...(opening && { adminChannelIdleMs: 50 }) })
    // 통로가 닫힌 뒤면 저장이 sudo를 부르는 첫 자리가 통로이고, 열려 있으면 덮는 글이다
    if (opening) await sleep(300)
    const content = when === '임시 파일을 쓰는 중' ? 'port=81\n'.repeat(1_000_000) : 'port=81\n'
    const writing = when === '임시 파일을 쓰는 중'
    if (!writing) writeFileSync(join(s.sudo.dir, 'hold'), '')
    // root의 임시 파일은 /tmp에 생긴다
    const temporaries = (): string[] => readdirSync('/tmp').filter((name) => /^infradesk-[0-9a-f]{24}$/.test(name))
    const before = new Set(temporaries())
    const made = (): boolean => temporaries().some((name) => !before.has(name))
    const saving = s.files.save(s.id, s.path, s.file.ticket, content, true)
    if (writing) {
      let over = false
      void saving.then(() => (over = true))
      while (!made() && !over) await sleep(1)
      assert.ok(!over, '임시 파일을 보기 전에 저장이 끝났어요')
      s.files.forgetAdmin()
      assert.equal(s.content(), 'port=80\n')
    } else {
      await until(() => existsSync(join(s.sudo.dir, 'at')), 'sudo가 불리지 않았어요')
      s.files.forgetAdmin()
      rmSync(join(s.sudo.dir, 'hold'))
    }
    const result = await saving
    assert.equal(ok(result).kind, 'saved', JSON.stringify(result))
    assert.equal(s.content(), content)
    assert.equal(s.files.remembersAdmin(s.id), false)
    assert.equal(code(await s.files.save(s.id, s.path, (ok(result) as { ticket: number }).ticket, 'port=82\n', true)), 'need-admin')
  })
}

test('확인과 다시 보기는 쓴 때를 미루지 않는다', { skip }, async (t) => {
  const s = await opened(t, { adminIdleMs: 1200 })
  for (let i = 0; i < 9; i++) {
    await sleep(200)
    await s.files.check(s.id, s.path)
  }
  assert.equal(s.files.remembersAdmin(s.id), false)
})

test('계속 써도 비밀번호를 받은 때부터 최대 시간이 지나면 잊는다', { skip }, async (t) => {
  const s = await practice(t, { adminMaxMs: 1500 })
  ok(await s.unlock())
  const began = Date.now()
  while (s.files.remembersAdmin(s.id) && Date.now() - began < 6000) {
    await s.files.list(s.id, s.vault)
    await sleep(100)
  }
  assert.ok(Date.now() - began >= 1300 && Date.now() - began < 4000, String(Date.now() - began))
  assert.equal(code(await s.files.list(s.id, s.vault)), 'need-admin')
})

test('저장을 확인한 파일은 확인한 때부터 정한 시간만 기억하고, 잠그면 잊는다', { skip }, async (t) => {
  const s = await opened(t, { mode: 'nopasswd', adminIdleMs: 1000 })
  const asks = async () => ok(await s.files.sudoAsks(s.id, s.path))
  assert.deepEqual(await asks(), { password: false, confirmed: false })
  ok(await s.files.save(s.id, s.path, s.file.ticket, 'port=81\n', true))
  assert.equal((await asks()).confirmed, true)
  await sleep(1100)
  assert.equal((await asks()).confirmed, false)
  const again = ok(await s.files.read(s.id, s.path))
  ok(await s.files.save(s.id, s.path, again.ticket, 'port=82\n', true))
  s.files.forgetAdmin()
  assert.equal((await asks()).confirmed, false)
})

test('관리자 권한의 글을 돌리다 끊기면, 시작하기 전이든 다 돌고 나서든 살펴보기·만들기·이름 바꾸기가 끊겼다고 한다', { skip }, async (t) => {
  const s = await practice(t)
  ok(await s.unlock())
  const reached = join(s.sudo.dir, 'reached')
  const asks = {
    살펴보기: () => s.files.work.removeLook(s.id, [s.path], true),
    // 만들기와 이름 바꾸기는 글(진짜 경로 확인)이 끝나기 전에는 서버를 바꾸지 않는다
    만들기: () => s.files.work.create(s.id, s.vault, 'new.txt', 'file', true),
    '이름 바꾸기': () => s.files.work.rename(s.id, s.path, 'other', true)
  }
  // 뒤의 것은 글이 다 돌고 끝을 알리기 전에 붙잡는다
  const when = { '시작 전': 'touch "$dir/reached"; sleep 1\\n', '끝을 알리기 전': '"$@"; touch "$dir/reached"; sleep 1; exit\\n' }
  for (const [moment, hook] of Object.entries(when))
    for (const [name, ask] of Object.entries(asks)) {
      // 통로는 붙잡기 전에 열어 둔다
      ok(await s.files.list(s.id, s.vault))
      rmSync(reached, { force: true })
      s.sudo.hook(hook)
      const asking = ask()
      await until(() => existsSync(reached), `${name} ${moment}: 글이 가지 않았어요`)
      s.cut()
      const result = await asking
      s.sudo.hook('')
      assert.deepEqual([code(result), !result.ok && result.message], ['disconnected', '연결이 끊겼어요'], `${name} ${moment}`)
      await sleep(1100)
    }
  assert.deepEqual([readdirSync(s.vault), readFileSync(s.path, 'utf8')], [['conf'], 'port=80\n'])
})

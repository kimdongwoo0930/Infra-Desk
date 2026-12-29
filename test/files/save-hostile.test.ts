// 꾸민 서버에서 저장하기: 어느 자리에서 끊겨도 원래 파일이나 임시 파일이 온전하다, 꽉 찬 디스크, 답 없음, 속이는 크기
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type ssh2 from 'ssh2'
import type { OpenedFile } from '../../src/shared/models/files'
import { cksum } from '../../src/main/ssh/files/cksum'
import { code, filesAt, FILE, ok, STATUS, type FilesOptions, type ServerSftp } from '../helpers/files'
import { server, until } from '../helpers/pool'

const OLD = 'old line\n'.repeat(20)
const NEW = 'new content\n'.repeat(30)
const PATH = '/srv/app.conf'

interface Faults {
  /** 이 번째 요청(SFTP나 exec)에서 답하지 않고 연결을 끊는다 */
  cutAt?: number
  /** 옮겨 담기: 반만 쓰고 실패, 답 없음, 거절 */
  /** full: 다 못 쓰고 되돌리지도 못한다. rollback: 다 못 써서 되돌린다 */
  copy?: 'full' | 'rollback' | 'silent' | 'refused'
  /** 임시 파일의 크기를 속인다 */
  tempSize?: number
  /** /tmp에 만들지 못한다 */
  noTmp?: true
  /** 누구나 쓰는데 sticky가 없는 /tmp */
  openTmp?: true
  /** 임시 파일을 만들면 이 권한. fsetstat을 들어주는지 */
  tempMode?: number
  chmod?: boolean
  /** 명령이 이 번호로 끝난다 */
  exit?: number
  /** 이 폴더를 열면 답이 없다 */
  frozen?: string
}

async function fake(t: TestContext, faults: Faults = {}, options: FilesOptions = {}) {
  const disk = new Map<string, Buffer>([[PATH, Buffer.from(OLD)]])
  const scripts: string[] = []
  let requests = 0
  /** 끊을 차례면 true */
  const cut = (connection: ssh2.Connection): boolean => {
    if (++requests !== faults.cutAt) return false
    connection.end()
    return true
  }

  function serveSftp(sftp: ServerSftp, connection: ssh2.Connection): void {
    const handles = new Map<string, string>()
    let next = 0
    const modes = new Map<string, number>()
    const stat = (id: number, path: string): void => {
      if (path === '/tmp') return void sftp.attrs(id, { mode: faults.openTmp ? 0o040777 : 0o041777, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 })
      const file = disk.get(path)
      if (!file) return void sftp.status(id, STATUS.NO_SUCH_FILE)
      const size = faults.tempSize !== undefined && path.includes('infradesk-') ? faults.tempSize : file.length
      const mode = modes.get(path) ?? (path.includes('infradesk-') ? (faults.tempMode ?? 0o100600) : FILE)
      sftp.attrs(id, { mode, uid: 1000, gid: 1000, size, atime: 0, mtime: 1_700_000_000 })
    }
    const on = (name: string, answer: (id: number, ...args: never[]) => void): void =>
      void sftp.on(name as 'STAT', ((id: number, ...args: never[]) => {
        if (!cut(connection)) answer(id, ...args)
      }) as never)
    on('REALPATH', (id, path: string) => sftp.name(id, [{ filename: path === '.' ? '/home/u' : path, longname: '', attrs: {} as never }]))
    on('STAT', (id, path: string) => stat(id, path))
    on('FSTAT', (id, handle: Buffer) => stat(id, handles.get(String(handle))!))
    on('OPEN', (id, path: string, flags: number) => {
      const creating = (flags & 0x08) !== 0
      if (creating && faults.noTmp && path.startsWith('/tmp/')) return void sftp.status(id, STATUS.PERMISSION_DENIED)
      if (creating) disk.set(path, Buffer.alloc(0))
      else if (!disk.has(path)) return void sftp.status(id, STATUS.NO_SUCH_FILE)
      const handle = Buffer.from(`h${next++}`)
      handles.set(String(handle), path)
      sftp.handle(id, handle)
    })
    on('READ', (id, handle: Buffer, offset: number, length: number) => {
      const file = disk.get(handles.get(String(handle))!)!
      if (offset >= file.length) sftp.status(id, STATUS.EOF)
      else sftp.data(id, file.subarray(offset, offset + length))
    })
    on('WRITE', (id, handle: Buffer, offset: number, data: Buffer) => {
      const path = handles.get(String(handle))!
      const file = disk.get(path)!
      const grown = Buffer.alloc(Math.max(file.length, offset + data.length))
      file.copy(grown)
      data.copy(grown, offset)
      disk.set(path, grown)
      sftp.status(id, STATUS.OK)
    })
    on('FSETSTAT', (id, handle: Buffer, given: { mode: number }) => {
      if (faults.chmod) modes.set(handles.get(String(handle))!, 0o100000 | given.mode)
      sftp.status(id, STATUS.OK)
    })
    on('OPENDIR', (id, path: string) => {
      if (path !== faults.frozen) sftp.status(id, STATUS.NO_SUCH_FILE)
    })
    on('CLOSE', (id) => sftp.status(id, STATUS.OK))
    on('REMOVE', (id, path: string) => sftp.status(id, disk.delete(path) ? STATUS.OK : STATUS.NO_SUCH_FILE))
  }

  /** 8진수로 온 글을 풀어 /bin/sh가 하는 일을 흉내낸다 */
  function run(line: string, channel: ssh2.ServerChannel, connection: ssh2.Connection): void {
    const octal = /^printf '((?:\\[0-7]{3})+)' \| env LC_ALL=C \/bin\/sh$/.exec(line)![1]!
    const script = Buffer.from(octal.split('\\').slice(1).map((n) => parseInt(n, 8))).toString('utf8')
    // 저장 확인: 앞의 글은 끝났다고 답한다
    const asked = /^done='([^']+)'$/m.exec(script)
    if (asked) {
      channel.write(`${asked[1]}\n`)
      channel.exit(0)
      return void channel.end()
    }
    scripts.push(script)
    const temp = /^from='([^']+)'$/m.exec(script)![1]!
    const target = /^to='([^']+)'$/m.exec(script)![1]!
    const expected = /\[ "\$now" = '([^']+)' \]/.exec(script)![1]!
    const content = disk.get(temp)!
    const half = (): void => void disk.set(target, content.subarray(0, content.length >> 1))
    const start = /printf '%s\\n' '([^']+)'/.exec(script)![1]!
    const done = /printf '%s %s\\n' '([^']+)'/.exec(script)![1]!
    channel.write(`.bashrc가 찍은 글\n${start}\n`)
    const backup = /^kept='([^']+)'$/m.exec(script)![1]!
    const end = (status: number): void => {
      // 제대로 끝나면(저장, 되돌림) 스크립트가 임시 파일을 지운다
      if (status === 0 || status === 17) disk.delete(temp), disk.delete(backup), disk.delete(/^run='([^']+)'$/m.exec(script)![1]!)
      if (status === 0) channel.write(`${done} ${cksum(disk.get(target)!)}\n`)
      channel.exit(status)
      channel.end()
    }
    // 도는 가운데 끊기면 반만 써진다
    if (++requests === faults.cutAt) {
      half()
      return void connection.end()
    }
    if (faults.exit !== undefined) return end(faults.exit)
    if (cksum(disk.get(target)!) !== expected) return end(12)
    if (faults.copy === 'silent') return void half()
    if (faults.copy === 'rollback') return end(17)
    if (faults.copy === 'full') {
      disk.set(backup, Buffer.from(disk.get(target)!))
      half()
      return end(13)
    }
    disk.set(target, Buffer.from(content))
    end(0)
  }

  const ssh = await server(t, {
    exec: undefined,
    session: (accept, _reject, connection) => {
      const session = accept()
      session.on('sftp', (acceptSftp) => {
        const sftp = acceptSftp()
        sftp.on('error', () => {})
        serveSftp(sftp, connection)
      })
      session.on('exec', (acceptExec, rejectExec, info) => {
        // 로그인 뒤의 서버 정보 읽기는 거절한다
        if (!info.command.startsWith('printf ')) return void rejectExec?.()
        if (faults.copy === 'refused') return void rejectExec?.()
        run(info.command, acceptExec(), connection)
      })
    }
  })
  const made = await filesAt(t, ssh.port, { requestMs: 500, copyMs: 800, ...options })
  const open = async (): Promise<OpenedFile> => ok(await made.files.read(made.saved.id, PATH))
  const save = async (file: OpenedFile, text = NEW) => made.files.save(made.saved.id, PATH, file.ticket, text)
  const temps = (): string[] => [...disk.keys()].filter((path) => path.includes('infradesk-'))
  const content = (path: string): string | undefined => disk.get(path)?.toString()
  return { ...made, ssh, disk, scripts, open, save, temps, content, requests: () => requests }
}

test('저장한다. 임시 파일은 지운다', async (t) => {
  const s = await fake(t)
  assert.equal(ok(await s.save(await s.open())).kind, 'saved')
  assert.equal(s.content(PATH), NEW)
  assert.deepEqual(s.temps(), [])
  assert.match(s.scripts[0]!, /^from='\/tmp\/infradesk-[0-9a-f]{24}'\nto='\/srv\/app.conf'$[^]*cat <&3 > "\$to" && /m)
})

test('저장하는 동안 어느 자리에서 끊겨도 원래 파일이 온전하거나 임시 파일이 온전하다', async (t) => {
  // 읽기까지의 요청 수와 저장을 끝내는 요청 수를 센다
  const counted = await fake(t)
  const file = await counted.open()
  const read = counted.requests()
  ok(await counted.save(file))
  const all = counted.requests()
  assert.ok(all - read >= 10, `${read}..${all}`)

  for (let at = read + 1; at <= all; at++) {
    t.diagnostic(`${at}/${all}`)
    const s = await fake(t, { cutAt: at })
    const opened = await s.open()
    const result = await s.save(opened)
    const original = s.content(PATH)
    const whole = s.temps().filter((path) => s.content(path) === NEW)
    assert.ok(original === OLD || original === NEW || whole.length === 1, `${at}번째: ${original?.length}, ${s.temps()}`)
    if (result.ok) assert.equal(original, NEW, `${at}번째: 저장됐다고 했으면 새 내용이다`)
    else if (result.code === 'unknown') assert.ok(whole.some((path) => result.message.includes(path)), `${at}번째: ${result.message}`)
    else {
      assert.equal(original, OLD, `${at}번째: ${result.code}`)
      // 다음에 연결하면 남은 임시 파일을 지운다
      s.files.connected(s.saved.id)
      await until(() => s.temps().length === 0, `${at}번째: 임시 파일 ${s.temps()}`)
    }
  }
})

test('명령을 받지 않는 서버에서는 손댄 것이 없어서 임시 파일을 지우고 그렇게 알린다', async (t) => {
  const s = await fake(t, { copy: 'refused' })
  const result = await s.save(await s.open())
  assert.deepEqual([code(result), s.content(PATH), s.temps()], ['no-command', OLD, []])
  assert.ok(!result.ok && result.message === '이 서버에서는 저장할 수 없어요')
})

test('답이 없으면, 임시 파일을 남기고 어디 있는지 알린다', async (t) => {
  const s = await fake(t, { copy: 'silent' })
  const result = await s.save(await s.open())
  assert.equal(code(result), 'unknown')
  // 새 내용의 임시 파일과, 앱이 먼저 만들어 둔 사본 자리와 pid를 적을 자리
  const left = s.temps()
  assert.equal(left.length, 3)
  const temp = left.find((path) => s.content(path) === NEW)
  assert.ok(!result.ok && result.message === `저장이 끝났는지 확인하지 못했어요. 새 내용은 서버의 ${temp}에 있어요`)
  // 다음에 연결해도 지우지 않는다
  s.files.connected(s.saved.id)
  ok(await s.files.home(s.saved.id))
  assert.deepEqual(s.temps(), left)
})

test('써지지 않아 되돌렸으면 원래 파일은 그대로고, 다음 저장은 다시 묻지 않는다', async (t) => {
  const faults: Faults = { copy: 'rollback' }
  const s = await fake(t, faults)
  const file = await s.open()
  const result = await s.save(file)
  assert.deepEqual([code(result), s.content(PATH), s.temps()], ['untouched', OLD, []])
  assert.ok(!result.ok && result.message === '저장하지 못했어요. 서버의 파일은 그대로예요. 디스크가 꽉 찼을 수 있어요')
  delete faults.copy
  assert.equal(ok(await s.save(file)).kind, 'saved')
})

test('되돌리지도 못하면 원래 내용과 새 내용을 둘 다 남기고 자리를 알린다', async (t) => {
  const s = await fake(t, { copy: 'full' })
  const result = await s.save(await s.open())
  assert.equal(code(result), 'broken')
  const temps = s.temps()
  const [old, made] = [temps.find((path) => s.content(path) === OLD)!, temps.find((path) => s.content(path) === NEW)!]
  assert.ok(!result.ok && result.message === `저장하다 실패해서 서버의 파일이 일부만 남았어요. 원래 내용은 서버의 ${old}에, 새 내용은 ${made}에 있어요`, String(!result.ok && result.message))
  // 다음에 연결해도, 덮어써 저장해도 지우지 않는다
  s.files.connected(s.saved.id)
  ok(await s.files.home(s.saved.id))
  assert.equal(s.temps().length, 2)
})

test('올린 크기가 다르면 원래 파일에 손대지 않는다', async (t) => {
  const s = await fake(t, { tempSize: 3 })
  const result = await s.save(await s.open())
  assert.equal(code(result), 'upload')
  assert.deepEqual([s.content(PATH), s.temps(), s.scripts.length], [OLD, [], 0])
})

test('/tmp에 만들지 못하면 로그인 폴더에 만든다', async (t) => {
  const s = await fake(t, { noTmp: true })
  ok(await s.save(await s.open()))
  assert.match(s.scripts[0]!, /^from='\/home\/u\/\.infradesk-[0-9a-f]{24}'$/m)
  assert.equal(s.content(PATH), NEW)
})

test('같은 파일을 저장하는 중에는 또 저장하지 않는다', async (t) => {
  const s = await fake(t)
  const file = await s.open()
  const [first, second] = await Promise.all([s.save(file), s.save(file)])
  assert.deepEqual([code(first), code(second)], ['ok', 'busy'])
})

test('원래 파일이 그대로인 번호는 임시 파일을 지우고, 되돌리지 못했거나 모르는 번호는 남긴다', async (t) => {
  for (const [exit, expected, kept] of [[10, 'upload', 0], [11, 'not-file', 0], [12, 'ok', 0], [14, 'no-cksum', 0], [16, 'untouched', 0], [17, 'untouched', 0], [13, 'broken', 2], [2, 'unknown', 3]] as const) {
    t.diagnostic(`exit ${exit}`)
    const s = await fake(t, { exit })
    const result = await s.save(await s.open())
    assert.deepEqual([code(result), s.temps().length, s.content(PATH)], [expected, kept, OLD], String(exit))
    if (exit === 12) assert.ok(result.ok && result.value.kind === 'conflict')
    if (exit === 14) assert.ok(!result.ok && result.message === '이 서버에서는 저장할 수 없어요')
  }
})

test('임시 파일을 남이 읽을 수 있으면 내용을 쓰지 않는다. 고칠 수 있으면 고치고 쓴다', async (t) => {
  const forced = await fake(t, { tempMode: 0o100644 })
  assert.equal(code(await forced.save(await forced.open())), 'exposed')
  assert.deepEqual([forced.content(PATH), forced.temps(), forced.scripts.length], [OLD, [], 0])
  const fixed = await fake(t, { tempMode: 0o100644, chmod: true })
  ok(await fixed.save(await fixed.open()))
  assert.equal(fixed.content(PATH), NEW)
  const open = await fake(t, { openTmp: true })
  ok(await open.save(await open.open()))
  assert.match(open.scripts[0]!, /^from='\/home\/u\/\.infradesk-/m)
})

test('끝을 모르는 저장은 다시 볼 때 새 내용과 같으면 저장된 것이고, 남긴 임시 파일을 지운다', async (t) => {
  const faults: Faults = { copy: 'silent' }
  const s = await fake(t, faults)
  const file = await s.open()
  assert.equal(code(await s.save(file)), 'unknown')
  const left = s.temps()
  assert.equal(await s.files.settle(s.saved.id, PATH), null)
  assert.deepEqual(s.temps(), left)
  // 서버에서는 끝까지 갔었다
  s.disk.set(PATH, Buffer.from(NEW))
  const settled = await s.files.settle(s.saved.id, PATH)
  assert.equal(settled?.kind, 'saved')
  assert.deepEqual(s.temps(), [])
  // 남겨 둔 것은 다음에 제대로 저장했을 때도 지운다
  faults.copy = 'silent'
  assert.ok(settled?.kind === 'saved')
  const failed = await s.files.save(s.saved.id, PATH, settled.ticket, 'third\n')
  assert.equal(code(failed), 'unknown')
  delete faults.copy
  const again = ok(await s.save(await s.open(), 'fourth\n'))
  assert.equal(again.kind, 'saved')
  assert.deepEqual(s.temps(), [])
})

test('덮어쓰기 번호는 한 번만 듣고, 앞의 번호로 저장하면 다시 묻는다', async (t) => {
  const s = await fake(t)
  const file = await s.open()
  s.disk.set(PATH, Buffer.from('theirs\n'))
  const conflict = ok(await s.save(file))
  assert.ok(conflict.kind === 'conflict')
  // 취소하고 다시 저장하면 또 묻는다
  const asked = ok(await s.save(file))
  assert.ok(asked.kind === 'conflict')
  assert.equal(code(await s.files.save(s.saved.id, PATH, conflict.ticket, NEW)), 'stale')
  assert.equal(ok(await s.files.save(s.saved.id, PATH, asked.ticket, NEW)).kind, 'saved')
  assert.equal(code(await s.files.save(s.saved.id, PATH, asked.ticket, NEW)), 'stale')
  assert.equal(s.content(PATH), NEW)
})

test('멈춘 폴더를 펼쳐 파일 연결이 끊기는 것과 저장이 겹쳐도 같은 규칙이다', async (t) => {
  // 이 시간은 처음 여는 요청에도 걸린다. 느린 컴퓨터에서도 여는 것은 되게 넉넉히 두고, 끊기는 때의 앞뒤에서 저장을 시작한다
  const requestMs = 600
  for (const delay of [0, requestMs - 40, requestMs - 5, requestMs + 20]) {
    const s = await fake(t, { frozen: '/frozen' }, { requestMs })
    const file = await s.open()
    const listing = s.files.list(s.saved.id, '/frozen')
    await new Promise((resolve) => setTimeout(resolve, delay))
    const result = await s.save(file)
    await listing
    const whole = s.temps().filter((path) => s.content(path) === NEW)
    const original = s.content(PATH)
    assert.ok(original === OLD || original === NEW || whole.length === 1, `${delay}ms: ${original?.length}`)
    if (result.ok) assert.equal(original, NEW)
    else if (result.code !== 'unknown') assert.equal(original, OLD, `${delay}ms: ${result.code}`)
  }
})

test('다시 볼 때 옛것도 새것도 아니면 아직 쓰는 중이라 몇 번 더 본다', async (t) => {
  const s = await fake(t, { copy: 'silent' }, { settleEveryMs: 300 })
  assert.equal(code(await s.save(await s.open())), 'unknown')
  // 반만 써진 것이 조금 뒤에 다 써진다
  setTimeout(() => s.disk.set(PATH, Buffer.from(NEW)), 450)
  assert.equal((await s.files.settle(s.saved.id, PATH))?.kind, 'saved')
})

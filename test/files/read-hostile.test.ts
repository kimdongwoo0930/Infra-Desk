// 꾸민 SFTP 서버에서 파일 읽기: 짧은 답, 속이는 크기, 끝없는 내용, 뒤바뀐 순서, 끊김, 답 없음, 취소
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { OpenedFile } from '../../src/shared/models/files'
import { attrs, code, DIR, FILE, filesAt, ok, sftpServer, STATUS, type FilesOptions, type ServerSftp } from '../helpers/files'
import { until } from '../helpers/pool'

const small = { max: 4096, ends: 512, chunk: 256, parallel: 4, start: 4 }
/** 줄마다 16byte */
const TEXT = Buffer.from(Array.from({ length: 100 }, (_, i) => `line ${String(i).padStart(3, '0')} ${'.'.repeat(6)}\n`).join(''))

interface Fake {
  content?: Buffer
  /** stat과 fstat이 말하는 크기 */
  size?: (asked: 'stat' | 'fstat', count: number) => number
  mode?: (asked: 'stat' | 'fstat') => number
  open?: (sftp: ServerSftp, id: number) => void
  read?: (sftp: ServerSftp, id: number, offset: number, length: number) => void
}

async function serve(t: TestContext, fake: Fake = {}, options: FilesOptions = {}) {
  const content = fake.content ?? TEXT
  const seen = { closed: 0, opened: 0, reads: 0 }
  let fstats = 0
  const ssh = await sftpServer(t, {
    sftp: (sftp) => {
      const answer = (id: number, asked: 'stat' | 'fstat'): void =>
        void sftp.attrs(id, { ...attrs(fake.mode?.(asked) ?? FILE), size: fake.size?.(asked, asked === 'fstat' ? ++fstats : 0) ?? content.length })
      sftp.on('STAT', (id) => answer(id, 'stat'))
      sftp.on('FSTAT', (id) => answer(id, 'fstat'))
      sftp.on('OPEN', (id) => (seen.opened++, fake.open ? fake.open(sftp, id) : sftp.handle(id, Buffer.from('h'))))
      sftp.on('CLOSE', (id) => (seen.closed++, sftp.status(id, STATUS.OK)))
      sftp.on('READ', (id, _handle, offset, length) => {
        seen.reads++
        if (fake.read) return fake.read(sftp, id, offset, length)
        if (offset >= content.length) sftp.status(id, STATUS.EOF)
        else sftp.data(id, content.subarray(offset, offset + length))
      })
    }
  })
  const made = await filesAt(t, ssh.port, { readLimits: small, ...options })
  const read = () => made.files.read(made.saved.id, '/srv/a')
  return { ...made, ssh, seen, read }
}

const whole = (file: OpenedFile): string => (file.content.kind === 'whole' ? file.content.text : assert.fail('통째가 아니에요'))
const send = (sftp: ServerSftp, id: number, content: Buffer, offset: number, length: number): void =>
  void (offset >= content.length ? sftp.status(id, STATUS.EOF) : sftp.data(id, content.subarray(offset, offset + length)))

test('짧게 주는 답을 이어 붙인다', async (t) => {
  const { read } = await serve(t, { read: (sftp, id, offset, length) => send(sftp, id, TEXT, offset, Math.min(length, 7)) })
  assert.equal(whole(ok(await read())), TEXT.toString())
})

test('순서가 뒤바뀐 답도 제자리에 놓는다', async (t) => {
  let n = 0
  const { read } = await serve(t, { read: (sftp, id, offset, length) => void setTimeout(() => send(sftp, id, TEXT, offset, length), (n++ % 4 === 0 ? 30 : 4 - (n % 4)) * 2) })
  assert.equal(whole(ok(await read())), TEXT.toString())
})

test('크기를 작게 속여도 끝까지 읽고, 크게 속여도 있는 만큼만 담는다', async (t) => {
  for (const size of [0, 10, 3000]) {
    const { read } = await serve(t, { size: () => size })
    const file = ok(await read())
    assert.equal(whole(file), TEXT.toString(), String(size))
    assert.equal(file.size, TEXT.length)
  }
})

test('끝없이 주는 내용은 상한에서 멈추고 앞부분만 보여준다', async (t) => {
  const { read, seen } = await serve(t, { size: () => 0, read: (sftp, id, _offset, length) => void sftp.data(id, Buffer.alloc(length, 'y')) })
  const file = ok(await read())
  assert.ok(file.content.kind === 'ends')
  assert.deepEqual([file.content.head.length, file.content.tail, file.content.skipped], [small.ends, '', 0])
  assert.ok(seen.reads < 100, String(seen.reads))
  assert.equal(seen.closed, 1)
})

test('읽는 동안 커져서 상한을 넘으면 앞뒤를 보여준다', async (t) => {
  const grown = Buffer.concat(Array(5).fill(TEXT))
  // stat과 첫 fstat은 작다고 한다
  const { read } = await serve(t, { content: grown, size: (asked, count) => (asked === 'fstat' && count > 1 ? grown.length : 100) })
  const file = ok(await read())
  assert.ok(file.content.kind === 'ends')
  assert.equal(file.size, grown.length)
  assert.equal(file.content.head.length + file.content.tail.length + file.content.skipped, grown.length)
  assert.ok(file.content.tail.endsWith('line 099 ......\n'))
})

test('1byte씩 주는 서버도 끝이 난다', async (t) => {
  const { read } = await serve(t, { size: () => 0, read: (sftp, id) => void sftp.data(id, Buffer.from('z')) })
  const result = await read()
  assert.ok(result.ok || result.code === 'failed')
})

test('보자마자 다른 것으로 바뀌었으면 읽지 않는다', async (t) => {
  const swapped = await serve(t, { mode: (asked) => (asked === 'stat' ? FILE : DIR) })
  assert.equal(code(await swapped.read()), 'not-file')
  assert.deepEqual([swapped.seen.reads, swapped.seen.closed], [0, 1])
  const gone = await serve(t, { open: (sftp, id) => void sftp.status(id, STATUS.NO_SUCH_FILE) })
  assert.equal(code(await gone.read()), 'not-found')
  const fifo = await serve(t, { mode: () => 0o010644 })
  assert.equal(code(await fifo.read()), 'not-file')
  assert.equal(fifo.seen.opened, 0)
})

test('읽다가 끊기면 실패로 끝나고 다시 읽으면 된다', async (t) => {
  let cut = true
  const { read, ssh } = await serve(t, { read: (sftp, id, offset, length) => (cut ? void ((cut = false), sftp.end()) : send(sftp, id, TEXT, offset, length)) })
  const first = await read()
  assert.equal(code(first), 'disconnected')
  assert.ok(!first.ok && first.message === '연결이 끊겨서 읽지 못했어요')
  assert.equal(whole(ok(await read())), TEXT.toString())
  assert.ok(ssh.logins() <= 2)
})

test('답이 없으면 시간 제한으로 끝난다', async (t) => {
  const { read } = await serve(t, { read: () => {} }, { requestMs: 300 })
  assert.equal(code(await read()), 'failed')
})

test('탭을 닫으면 읽던 것을 그만두고 핸들을 닫는다', async (t) => {
  const held: (() => void)[] = []
  const { read, files, saved, seen } = await serve(t, { read: (sftp, id, offset, length) => void held.push(() => send(sftp, id, TEXT, offset, length)) })
  const reading = read()
  await until(() => held.length > 0, '읽기 시작')
  const asked = seen.reads
  files.drop(saved.id, '/srv/a')
  for (const answer of held.splice(0)) answer()
  assert.equal(code(await reading), 'cancelled')
  assert.deepEqual([seen.reads, seen.closed, files.snapshot(saved.id, '/srv/a')], [asked, 1, undefined])
})

test('UTF-8이 아닌 글자와 NUL은 다른 말로 거절한다', async (t) => {
  const euckr = await serve(t, { content: Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0a]) })
  const result = await euckr.read()
  assert.equal(code(result), 'not-utf8')
  assert.ok(!result.ok && result.message === 'UTF-8 글자가 아니라서 열 수 없어요')
  const binary = await serve(t, { content: Buffer.from([1, 0, 2]) })
  assert.equal(code(await binary.read()), 'not-text')
})

/** 답마다 delay(ms) 뒤에. 동시에 온 요청 수를 센다 */
function counting(delay: (waiting: number) => number) {
  const seen = { now: 0, most: 0 }
  const read = (sftp: ServerSftp, id: number, offset: number, length: number): void => {
    seen.most = Math.max(seen.most, ++seen.now)
    setTimeout(() => (seen.now--, send(sftp, id, TEXT, offset, length)), delay(seen.now))
  }
  return { seen, read }
}

test('답이 빠르면 동시에 청하는 수를 늘리고, 밀리면 늘리지 않는다', async (t) => {
  const paced = { ...small, chunk: 64, parallel: 8, start: 2, queueLowMs: 15, queueHighMs: 40 }
  const fast = counting(() => 5)
  const quick = await serve(t, { read: fast.read }, { readLimits: paced })
  assert.equal(whole(ok(await quick.read())), TEXT.toString())
  assert.ok(fast.seen.most >= 5, String(fast.seen.most))
  // 좁은 회선처럼 앞의 것이 끝나야 다음 답이 나간다
  let free = 0
  const slow = counting(() => {
    free = Math.max(free, performance.now()) + 25
    return free - performance.now()
  })
  const narrow = await serve(t, { read: slow.read }, { readLimits: paced })
  assert.equal(whole(ok(await narrow.read())), TEXT.toString())
  assert.ok(slow.seen.most <= 3, String(slow.seen.most))
})

test('답이 계속 와도 끝 시간이 지나면 너무 오래 걸려서 그만둔다. 받은 양을 알 수 있다', async (t) => {
  const { read, files, saved, seen } = await serve(t, { read: (sftp, id, offset, length) => void setTimeout(() => send(sftp, id, TEXT, offset, length), 100) }, { readLimits: { ...small, chunk: 64, parallel: 1, start: 1, ms: 450 } })
  assert.equal(files.progress(saved.id, '/srv/a'), null)
  const reading = read()
  await until(() => (files.progress(saved.id, '/srv/a')?.got ?? 0) > 0, '받은 양')
  assert.equal(files.progress(saved.id, '/srv/a')!.total, TEXT.length)
  const result = await reading
  assert.equal(code(result), 'too-slow')
  assert.ok(!result.ok && result.message === '너무 오래 걸려서 그만뒀어요')
  assert.equal(seen.closed, 1)
  assert.equal(files.progress(saved.id, '/srv/a'), null)
})

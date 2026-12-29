// 써 보기에서 나온 것: 실패한 파일의 자리, 올리는 중에 찬 서버 디스크, 서버를 목록에서 지울 때의 임시 파일
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { DIR, FILE, ok, sftpServer, STATUS } from '../helpers/files'
import { password, until } from '../helpers/pool'
import { tempDir } from '../helpers/temp'
import { namesUnder } from '../helpers/tree'
import { boxed, transfersAt } from './setup'

const root = process.getuid?.() === 0

test('폴더에서 실패한 파일은 앞의 10개까지 줄 아래의 상대 경로로 남긴다. 건너뛴 폴더의 수도 그대로', { skip: skipBoxed || root }, async (t) => {
  const s = await boxed(t)
  mkdirSync(s.at('d', 'in'), { recursive: true })
  mkdirSync(s.at('d', 'shut'))
  writeFileSync(s.at('d', 'fine'), 'x')
  for (let n = 0; n < 12; n++) writeFileSync(s.at('d', 'in', `no${n}`), 'x', { mode: 0o000 })
  writeFileSync(s.at('alone'), 'x', { mode: 0o000 })
  chmodSync(s.at('d', 'shut'), 0o000)
  // 임시 폴더를 지우기 전에 되돌린다
  const [folder, alone] = await s.get([s.at('d'), s.at('alone')]).finally(() => chmodSync(s.at('d', 'shut'), 0o700))
  assert.equal(folder!.state, 'stopped')
  assert.equal(folder!.skipped?.denied, 1)
  assert.equal(folder!.failures?.length, 10)
  assert.ok(folder!.failures!.every((path) => /^in\/no\d+$/.test(path)))
  // 파일 하나짜리 줄은 이름이 곧 자리다
  assert.equal(alone!.failures, undefined)
})

test('올리는 중에 서버의 디스크가 차면 그렇게 말한다. 자리가 남은 실패는 그대로', async (t) => {
  let space: number | undefined = 1000
  const server = await sftpServer(t, {
    sftp: (sftp) => {
      let listed = false
      const folder = { mode: DIR, uid: 1000, gid: 1000, size: 0, atime: 0, mtime: 0 }
      const file = { ...folder, mode: FILE }
      sftp.on('REALPATH', (id) => sftp.name(id, [{ filename: '/srv', longname: '', attrs: folder }]))
      sftp.on('STAT', (id) => sftp.attrs(id, folder))
      sftp.on('LSTAT', (id) => sftp.status(id, STATUS.NO_SUCH_FILE))
      sftp.on('OPENDIR', (id) => ((listed = false), sftp.handle(id, Buffer.from('d'))))
      sftp.on('READDIR', (id) => (listed ? sftp.status(id, STATUS.EOF) : ((listed = true), sftp.name(id, []))))
      sftp.on('OPEN', (id) => sftp.handle(id, Buffer.from('f')))
      sftp.on('FSTAT', (id) => sftp.attrs(id, file))
      sftp.on('CLOSE', (id) => sftp.status(id, STATUS.OK))
      sftp.on('REMOVE', (id) => sftp.status(id, STATUS.OK))
      sftp.on('WRITE', (id) => sftp.status(id, STATUS.FAILURE))
    }
  })
  const s = await transfersAt(t, server.port, undefined, password, { serverFree: async () => space })
  const source = join(tempDir(), 'a')
  writeFileSync(source, Buffer.alloc(5000))
  const send = async (): Promise<string | undefined> => {
    const look = ok(await s.transfers.lookUpload(s.id, '/srv', [source]))
    ok(await s.transfers.start(s.id, look.ticket, []))
    return (await s.settled()).at(-1)!.message
  }
  // 시작할 때의 자리 검사는 지나고, 올리는 중에 줄었다
  space = 100_000
  const look = ok(await s.transfers.lookUpload(s.id, '/srv', [source]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  space = 1000
  assert.equal((await s.settled()).at(-1)!.message, '서버의 디스크가 꽉 찼어요')
  space = undefined
  assert.equal(await send(), '올리지 못했어요')
  space = 100_000
  assert.equal(await send(), '올리지 못했어요')
})

test('서버를 목록에서 지우기 앞서 전송을 멈추고 서버의 임시 파일과 폴더, 이 PC의 임시 파일을 지운다', { skip: skipBoxed }, async (t) => {
  const s = await boxed(t, {}, { slow: { rate: 1_000_000 } })
  const srv = s.at('srv')
  mkdirSync(srv)
  mkdirSync(s.at('pc'))
  writeFileSync(join(srv, 'over'), 'old')
  for (const name of ['over', 'fresh']) writeFileSync(s.at('pc', name), Buffer.alloc(5_000_000, 1))
  writeFileSync(s.at('down'), Buffer.alloc(30_000_000, 1))
  const look = ok(await s.transfers.lookUpload(s.id, srv, [s.at('pc', 'over'), s.at('pc', 'fresh')]))
  ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
  const down = ok(await s.transfers.look(s.id, [s.at('down')]))
  ok(await s.transfers.start(s.id, down.ticket, []))
  await until(() => namesUnder(srv).length >= 4, '올리는 중')
  await s.transfers.removing(s.id)
  assert.deepEqual(readdirSync(srv), ['over'])
  assert.deepEqual(s.files(), [])
  assert.equal(s.transfers.running(), 0)
})

test('답이 없는 서버는 정한 시간만 기다리고 지나간다', { skip: skipBoxed }, async (t) => {
  const s = await boxed(t, { removeTidyMs: 200 }, { slow: { rate: 20_000 } })
  writeFileSync(s.at('big'), Buffer.alloc(5_000_000, 1))
  mkdirSync(s.at('srv'))
  const look = ok(await s.transfers.lookUpload(s.id, s.at('srv'), [s.at('big')]))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => readdirSync(s.at('srv')).length === 1, '올리는 중', 20_000)
  const from = performance.now()
  await s.transfers.removing(s.id)
  assert.ok(performance.now() - from < 3000)
})

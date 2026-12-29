// 못된 서버와 끊김: 이름, 거짓 크기, 끝없는 것, 멈춘 답. 어느 쪽이든 임시 파일이 남지 않는다
import { computerName } from '../../src/shared/config/os'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPart } from '../../src/main/localFiles/partFile'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { platform } from '../../src/main/system/platform'
import { localName } from '../../src/shared/rules/localName'
import { code, ok, STATUS } from '../helpers/files'
import { until } from '../helpers/pool'
import { hostile } from './setup'

const PC = computerName(platform().os)

const data = Buffer.alloc(200_000, 7)
const parts = (names: string[]): string[] => names.filter((name) => name.includes('.part'))

test('경로가 되는 이름은 거른다. 대소문자만 다른 이름은 번호를 붙인다', async (t) => {
  const s = await hostile(t, { files: { '/srv/d/': {}, '/srv/d/ok': { data }, '/srv/d/A.txt': { data: Buffer.from('upper') }, '/srv/d/a.txt': { data: Buffer.from('lower') }, '/srv/d/bad:name': { data } }, extra: ['..', '.', '../escape', 'x/y', '/etc/passwd'] })
  const [line] = await s.get(['/srv/d'])
  assert.equal(line!.state, 'done')
  // ':'는 리눅스에서는 그대로 쓸 수 있고 맥과 Windows에서는 _로 바꾼다
  assert.deepEqual(s.files(), ['d', 'd/A.txt', 'd/a (1).txt', `d/${localName('bad:name', platform().os)}`, 'd/ok'])
  assert.equal(readFileSync(join(s.into, 'd', 'a (1).txt'), 'utf8'), 'lower')
  assert.equal(existsSync(join(dirname(s.into), 'escape')), false)
})

test('말한 크기보다 짧으면 실패, 폴더의 나머지는 받는다', async (t) => {
  const s = await hostile(t, { files: { '/srv/d/': {}, '/srv/d/lie': { size: 900_000, data }, '/srv/d/ok': { data } } })
  const [line] = await s.get(['/srv/d'])
  assert.deepEqual([line!.state, line!.message, line!.filesDone], ['stopped', '파일 1개를 받지 못했어요. 받는 동안 서버의 파일이 짧아졌어요', 1])
  assert.deepEqual(s.files(), ['d', 'd/ok'])
})

test('크기를 0이라고 하면 끝까지 읽되 상한에서 멈춘다', async (t) => {
  const endless = await hostile(t, { files: { '/srv/proc': { size: 0 } }, read: (sftp, id) => (sftp.data(id, Buffer.alloc(1000)), true) }, { unknownMax: 10_000 })
  const [stopped] = await endless.get(['/srv/proc'])
  assert.deepEqual([stopped!.state, stopped!.message], ['stopped', '크기를 알 수 없는 파일이 너무 커요'])
  assert.deepEqual(endless.files(), [])

  const proc = await hostile(t, { files: { '/srv/proc': { size: 0, data } } })
  assert.equal((await proc.get(['/srv/proc']))[0]!.state, 'done')
  assert.ok(readFileSync(join(proc.into, 'proc')).equals(data))
})

test('끝없는 목록과 거짓으로 큰 크기는 시작하지 않는다', async (t) => {
  const listing = await hostile(t, { files: { '/srv/d/': {} }, endless: true }, { scanLimits: { entries: 500 } })
  assert.equal(code(await listing.transfers.look(listing.id, ['/srv/d'])), 'too-many')

  const huge = await hostile(t, { files: { '/srv/huge': { size: 2 ** 50, data } } })
  const look = ok(await huge.transfers.look(huge.id, ['/srv/huge']))
  assert.equal(code(await huge.transfers.start(huge.id, look.ticket, [])), 'no-space')
})

test('답이 멈춘 파일: 취소는 곧 듣고 임시 파일이 남지 않는다', async (t) => {
  const s = await hostile(t, { files: { '/srv/big': { data } }, read: (_sftp, _id, offset) => offset >= 32768 })
  const look = ok(await s.transfers.look(s.id, ['/srv/big']))
  const [id] = ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => parts(s.files()).length === 1 && s.transfers.list()[0]!.bytesDone > 0, '받기 시작')
  assert.equal(s.awake.held, 1)
  s.transfers.cancel(id!)
  assert.deepEqual([s.transfers.list()[0]!.state, s.awake.held], ['cancelled', 0])
  await until(() => s.files().length === 0, '임시 파일이 지워짐')
})

test('답이 멈추면 시간이 지나 멈춰 둔다', async (t) => {
  const s = await hostile(t, { files: { '/srv/big': { data } }, read: () => true }, { requestMs: 300 })
  const [line] = await s.get(['/srv/big'])
  assert.deepEqual([line!.state, line!.auto, s.awake.held], ['paused', true, 0])
  // 연결이 닫히는 대로 멈춤을 보인다. 임시 파일은 그 파일의 일이 끝나며 지운다
  await until(() => s.files().length === 0, '임시 파일이 지워짐')
})

test('받는 중에 끊기면 그 서버의 것이 모두 멈춰 두고 적게 받은 임시 파일은 없다. 조회 연결이 없으면 스스로 붙지 않는다', async (t) => {
  let cut = 0
  const s = await hostile(t, { files: { '/srv/a': { data }, '/srv/b': { data }, '/srv/c': { data } }, read: (_sftp, _id, offset, _length, connection) => (offset > 60_000 ? (cut++, connection.end(), true) : false) }, { parallel: 2 })
  const lines = await s.get(['/srv/a', '/srv/b', '/srv/c'])
  assert.deepEqual(lines.map((l) => [l.state, l.message]), Array(3).fill(['paused', undefined]))
  assert.equal(s.awake.held, 0)
  // 멈춤이 먼저 보이고 임시 파일은 그 파일의 일이 끝나며 지운다
  await until(() => s.files().length === 0, '임시 파일이 지워짐')
  const after = cut
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(cut, after)
})

test('앱이 꺼지면 받던 임시 파일을 바로 지운다', async (t) => {
  const s = await hostile(t, { files: { '/srv/big': { data } }, read: (_sftp, _id, offset) => offset >= 32768 })
  const look = ok(await s.transfers.look(s.id, ['/srv/big']))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => parts(s.files()).length === 1, '받기 시작')
  s.transfers.closeAll()
  assert.deepEqual([s.files(), s.awake.held], [[], 0])
})

test('임시 파일을 만든 바로 뒤에 앱이 꺼져도 남기지 않는다', async (t) => {
  let made = false
  const s = await hostile(t, { files: { '/srv/big': { data } }, read: () => true }, {
    // 만든 뒤 돌려받기까지의 틈을 벌린다
    async makePart(...args) {
      const part = await createPart(...args)
      made = true
      await new Promise((resolve) => setTimeout(resolve, 100))
      return part
    }
  })
  const look = ok(await s.transfers.look(s.id, ['/srv/big']))
  ok(await s.transfers.start(s.id, look.ticket, []))
  await until(() => made, '만듦')
  s.transfers.closeAll()
  assert.deepEqual(s.files(), [])
})

test('훑는 중에 취소한다', async (t) => {
  const s = await hostile(t, { files: { '/srv/d/': {} }, endless: true })
  const looking = s.transfers.look(s.id, ['/srv/d'])
  setTimeout(() => s.transfers.lookCancel(s.id), 100)
  assert.equal(code(await looking), 'cancelled')
})

test('살펴보는 중과 답을 기다리는 표를 세고, 화면이 없어지면 버린다', async (t) => {
  const s = await hostile(t, { files: { '/srv/a': { data } } })
  const looking = s.transfers.look(s.id, ['/srv/a'])
  assert.equal(s.transfers.choosing(), 1)
  const look = ok(await looking)
  assert.equal(s.transfers.choosing(), 1)
  s.transfers.lookCancelAll()
  assert.equal(s.transfers.choosing(), 0)
  assert.equal(code(await s.transfers.start(s.id, look.ticket, [])), 'stale')
})

test('올릴 것을 고르는 창이 떠 있는 동안도 센다', async (t) => {
  const s = await hostile(t, { files: {} })
  const done = s.transfers.picking(s.id)
  assert.equal(s.transfers.choosing(), 1)
  done()
  assert.equal(s.transfers.choosing(), 0)
})

test('채널은 정한 수만큼 쓴다. 서버가 채널을 더 주지 않아도 다 받는다', async (t) => {
  const files = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [`/srv/d/${name}`, { data }]))
  for (const [maxSessions, expected] of [[undefined, 2], [2, 1], [1, 1]] as const) {
    let most = 0
    // 채널마다 하나씩이면 동시에 열린 파일 수가 곧 채널 수다
    const s = await hostile(t, { files: { '/srv/d/': {}, ...files }, maxSessions, opened: (now) => (most = Math.max(most, now)) }, { filesPerChannel: 1 })
    const [line] = await s.get(['/srv/d'])
    assert.deepEqual([line!.state, line!.filesDone, most], ['done', 5, expected], `${maxSessions}`)
  }
})

test('작은 파일은 한 채널에서 겹쳐 받고, 조각 자리를 다 쓰는 큰 파일은 혼자 받는다', async (t) => {
  const small = Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`/srv/d/${n}`, { data: Buffer.alloc(8, 1) }]))
  let most = 0
  const few = await hostile(t, { files: { '/srv/d/': {}, ...small }, maxSessions: 2, opened: (now) => (most = Math.max(most, now)) }, { chunk: 10, parallel: 4 })
  const [done] = await few.get(['/srv/d'])
  assert.deepEqual([done!.state, done!.filesDone], ['done', 20])
  assert.ok(most > 2 && most <= 8, `${most}`)

  // 지키는 것은 열린 손잡이의 수가 아니다(닫기가 늦으면 는다). 청해 둔 조각의 수다
  const big = Buffer.alloc(310, 1)
  const files = Object.fromEntries(['a', 'b', 'c'].map((name) => [`/srv/d/${name}`, { data: big }]))
  /** 열린 파일마다 청한 곳 */
  const asked = new Map<string, number>()
  let waiting = 0
  let peak = 0
  /** 새 파일이 열릴 때 앞의 파일들에 아직 청하지 않은 조각 */
  let left = 0
  const s = await hostile(
    t,
    {
      files: { '/srv/d/': {}, ...files },
      maxSessions: 2,
      opened: (_now, path) => {
        left = Math.max(left, [...asked.values()].reduce((sum, end) => sum + Math.max(0, Math.ceil((big.length - end) / 10)), 0))
        asked.set(path, 0)
      },
      read: (sftp, id, offset, length, _connection, path) => {
        asked.set(path, Math.max(asked.get(path) ?? 0, offset + length))
        peak = Math.max(peak, ++waiting)
        setTimeout(() => {
          waiting--
          if (offset >= big.length) sftp.status(id, STATUS.EOF)
          else sftp.data(id, big.subarray(offset, offset + length))
        }, 2)
        return true
      }
    },
    { chunk: 10, parallel: 4 }
  )
  const [line] = await s.get(['/srv/d'])
  assert.deepEqual([line!.state, line!.filesDone], ['done', 3])
  assert.ok(peak <= 4, `답하지 않은 청 ${peak}`)
  assert.ok(left < 4, `앞의 파일에 남은 조각 ${left}`)
})

test('받는 중에 서버를 고치면 멈추고, 지우면 목록에서 뺀다', async (t) => {
  const s = await hostile(t, { files: { '/srv/big': { data } }, read: (_sftp, _id, offset) => offset >= 32768 })
  const start = async (): Promise<void> => {
    const look = ok(await s.transfers.look(s.id, ['/srv/big']))
    ok(await s.transfers.start(s.id, look.ticket, []))
    await until(() => parts(s.files()).length === 1, '받기 시작')
  }
  await start()
  const real = s.data.servers.get.bind(s.data.servers)
  s.data.servers.get = (id) => ({ ...real(id)!, host: '127.0.0.2' })
  s.transfers.serversChanged()
  assert.deepEqual([s.transfers.list()[0]!.state, s.transfers.list()[0]!.message], ['stopped', '서버 정보가 바뀌었어요'])
  await until(() => s.files().length === 0, '임시 파일이 지워짐')
  s.data.servers.get = real
  await start()
  s.data.servers.get = () => undefined
  s.transfers.serversChanged()
  assert.deepEqual([s.transfers.list(), s.awake.held], [[], 0])
  await until(() => s.files().length === 0, '임시 파일이 지워짐')
})

test('훑은 뒤에 커졌다고 하면 남은 공간을 다시 본다. 그대로인 것은 그냥 받는다', async (t) => {
  const files: Record<string, { size?: number; data?: Buffer }> = { '/srv/d/': {}, '/srv/d/grows': { data }, '/srv/d/same': { data } }
  let space = 1_000_000
  const s = await hostile(t, { files }, { free: async () => space, reserve: 500_000 })
  const look = ok(await s.transfers.look(s.id, ['/srv/d']))
  files['/srv/d/grows'] = { size: 2 ** 45, data }
  ok(await s.transfers.start(s.id, look.ticket, []))
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.message, line!.filesDone], ['stopped', `파일 1개를 받지 못했어요. 서버의 파일이 커졌고 이 ${PC}의 공간이 모자라요`, 1])
  assert.deepEqual([line!.bytes, line!.bytesDone], [2 * data.length, data.length])
  assert.deepEqual(s.files(), ['d', 'd/same'])

  // 남은 공간이 남겨 둘 것보다 적어도 그대로인 것은 받는다
  space = 2 * data.length + 10
  files['/srv/d/grows'] = { data }
  const [, again] = await s.get(['/srv/d/same'])
  assert.equal(again!.state, 'done')
})

test('조금 커진 것은 자리가 있으면 커진 만큼 다 받는다', async (t) => {
  const files: Record<string, { size?: number; data?: Buffer }> = { '/srv/log': { data: data.subarray(0, 1000) } }
  const s = await hostile(t, { files }, { free: async () => 10_000_000, reserve: 500_000 })
  const look = ok(await s.transfers.look(s.id, ['/srv/log']))
  files['/srv/log'] = { data }
  ok(await s.transfers.start(s.id, look.ticket, []))
  const [line] = await s.settled()
  assert.deepEqual([line!.state, line!.bytes, line!.bytesDone], ['done', data.length, data.length])
})

test('크기를 0이라고 하는 것은 한 줄에서 합친 상한이 있고, 받는 동안 남은 공간을 본다', async (t) => {
  const files: Record<string, { size?: number; data?: Buffer }> = { '/srv/d/': {} }
  for (let n = 0; n < 6; n++) files[`/srv/d/z${n}`] = { size: 0, data: Buffer.alloc(4000) }
  const total = await hostile(t, { files }, { unknownMax: 10_000, unknownTotal: 10_000 })
  const [line] = await total.get(['/srv/d'])
  assert.deepEqual([line!.state, line!.message, line!.filesDone], ['stopped', '파일 4개를 받지 못했어요. 크기를 알 수 없는 파일이 합쳐서 너무 커요', 2])
  assert.equal(total.files().length, 3)

  let asked = 0
  const tight = await hostile(t, { files }, { spaceCheck: 10_000, reserve: 500_000, free: async () => (asked++, 1000) })
  const [low] = await tight.get(['/srv/d'])
  assert.deepEqual([low!.state, low!.message, low!.filesDone], ['stopped', `파일 4개를 받지 못했어요. 이 ${PC}의 공간이 모자라서 멈췄어요`, 2])
  // 처음 시작할 때 한 번과, 간격을 넘긴 파일마다
  assert.equal(asked, 5)
})

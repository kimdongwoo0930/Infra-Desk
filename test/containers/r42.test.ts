// 써 보기 r42: 긴 이름, main이 지운 것을 창에 알리기, 끊긴 채 확인, 앱 밖에서 지운 셸, 이름 없는 볼륨의 글
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createEnvViews } from '../../src/main/containers/envViews'
import { createContainerShells } from '../../src/main/containers/shells'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { dialogName, midName, noticeName } from '../../src/renderer/src/lib/midName'
import { composeUnseen, removeText } from '../../src/renderer/src/features/containers/rules'
import { containerGoneExit } from '../../src/shared/config/containers'
import type { Container, EnvCleared } from '../../src/shared/models/containers'
import { ID } from './samples'
import { setup, skip } from './setup'

test('긴 이름: 창에는 다, 알림에는 가운데를 줄인다', () => {
  const [api, db] = ['my-discord-bot-production-api-1', 'my-discord-bot-production-db-1']
  assert.deepEqual([dialogName(api), dialogName(db)], [api, db])
  assert.equal(noticeName(api), 'my-discord-…uction-api-1')
  assert.notEqual(noticeName(api), noticeName(db))
  assert.equal(noticeName('a'.repeat(24)), 'a'.repeat(24))
  assert.equal(Array.from(dialogName('a'.repeat(300))).length, 128)
  // 두 칸짜리 글자를 반으로 자르지 않는다
  assert.equal(midName('😀'.repeat(10), 5), '😀😀…😀😀')
})

test('이름 없는 볼륨의 글: 없을 때만 "이미지는 남아요"', () => {
  const volume = (name: string) => ({ type: 'volume' as const, name, source: '/v', target: '/d', rw: true })
  const line = (...names: string[]) => removeText({ id: ID(1), name: 'db', mounts: names.map(volume) } as unknown as Container, [], 'me', false)[1]
  assert.equal(line(), '이미지는 남아요')
  assert.equal(line(ID(7)), '볼륨과 이미지는 남아요')
  assert.equal(line('db-data', ID(7)), '볼륨은 남아요: db-data 외 1개')
  assert.equal(line('db-data', 'logs'), '볼륨은 남아요: db-data, logs')
})

/** 서버 a, b의 환경변수를 여는 창들. lost에 든 서버는 끊긴 것 */
async function windows(ms = 60_000) {
  const told: [number, EnvCleared][] = []
  const lost = new Set<string>()
  const time = { ahead: 0 }
  const views = createEnvViews({
    read: async () => ({ state: 'ok', env: [['API_TOKEN', 'SECRET'], ['GREETING', 'hi']], image: [], compose: false }),
    mask: () => true,
    proof: (server) => (lost.has(server) ? { state: 'failed', why: 'lost' } : { name: 'redis', kind: async () => 'confirm', prove: async () => 'ok' }),
    note: () => {},
    cleared: (owner, what) => void told.push([owner, what]),
    now: () => Date.now() + time.ahead,
    ms
  })
  for (const [owner, server] of [[1, 'a'], [2, 'a'], [3, 'b']] as const) await views.open(owner, server, ID(1))
  return { views, told, lost, time }
}

test('main이 지우면 그 창에 한 번만 알리고, 다른 서버의 창은 두고, 화면이 닫은 것은 알리지 않는다', async () => {
  const { views, told } = await windows()
  views.clear('a')
  views.clear('a')
  assert.deepEqual(told, [1, 2].map((owner) => [owner, { serverId: 'a', containerId: ID(1), all: true }]))
  views.close(3)
  views.clear()
  assert.equal(told.length, 2)
  await views.open(1, 'a', ID(1))
  assert.equal(views.reveal(1, 'a', ID(1), 1), 'hi')
  assert.equal(told.length, 2)
})

test('정한 시간이 지나면 통과한 창에만, 한 번, 잠긴 값만이라고 알린다', async () => {
  const { views, told } = await windows(30)
  assert.equal((await views.unlock(1, 'a', ID(1))).state, 'ok')
  await sleep(80)
  views.reveal(1, 'a', ID(1), 0)
  assert.deepEqual(told, [[1, { serverId: 'a', containerId: ID(1), all: false }]])
  assert.equal(views.reveal(1, 'a', ID(1), 1), 'hi')

  // 잠자기로 타이머가 밀렸으면 값을 부를 때
  const late = await windows()
  await late.views.unlock(2, 'a', ID(1))
  late.time.ahead = 61_000
  assert.equal(late.views.reveal(2, 'a', ID(1), 0), undefined)
  assert.deepEqual(late.told.map(([owner, what]) => [owner, what.all]), [[2, false]])
})

test('끊긴 채 확인하면 연결이 끊겼다고 한다', async () => {
  const { views, lost } = await windows()
  lost.add('a')
  assert.deepEqual(await views.unlock(1, 'a', ID(1), Buffer.from('x')), { state: 'failed', message: '연결이 끊겼어요' })
  assert.equal(await views.ask(1, 'a', ID(1)), 'lost')
  views.clear('a')
  assert.equal(await views.ask(1, 'a', ID(1)), 'lost')
  assert.deepEqual(await views.unlock(1, 'a', ID(1), Buffer.from('x')), { state: 'failed', message: '연결이 끊겼어요' })
})

async function shell(t: TestContext, denied: boolean) {
  const s = await setup(t, { mode: 'nopasswd' })
  s.docker.install()
  if (denied) s.docker.put('denied')
  s.docker.put('no-such')
  const watch = { view: () => ({ containers: [{ id: ID(1), name: 'web' }] }), shell: () => s.reader.shell() } as unknown as ContainersWatch
  const got = await createContainerShells({ watch: () => watch, admin: s.admin }).open(s.server, s.connection, ID(1), { cols: 80, rows: 24 }, () => true)
  assert.ok('channel' in got)
  let text = ''
  let code: number | undefined
  got.channel.on('data', (data: Buffer) => (text += data.toString()))
  got.channel.on('exit', (exit: number) => (code = exit))
  await new Promise<void>((resolve) => (got.channel.on('close', () => resolve()), got.channel.resume()))
  return { ...s, text, code }
}

for (const denied of [false, true])
  test(`${denied ? 'sudo' : '일반 권한'}: 앱 밖에서 지운 컨테이너의 셸은 docker의 말 없이 정한 코드로 끝난다`, { skip }, async (t) => {
    const got = await shell(t, denied)
    assert.equal(got.code, containerGoneExit)
    assert.doesNotMatch(got.text, /No such|Error/)
    assert.ok(!got.docker.calls().some((call) => call.includes(' exec ')))
  })

test('셸: docker 소켓이 없는 것은 없는 컨테이너가 아니다', { skip }, async (t) => {
  const s = await setup(t, { mode: 'nopasswd' })
  s.docker.install()
  const watch = { view: () => ({ containers: [{ id: ID(1), name: 'web' }] }), shell: () => s.reader.shell() } as unknown as ContainersWatch
  s.docker.put('no-socket')
  const got = await createContainerShells({ watch: () => watch, admin: s.admin }).open(s.server, s.connection, ID(1), { cols: 80, rows: 24 }, () => true)
  assert.ok('channel' in got)
  let code: number | undefined
  got.channel.on('data', () => {})
  got.channel.on('exit', (exit: number) => (code = exit))
  got.channel.resume()
  // 없는 것으로 끝내지 않고 셸을 여는 데까지 간다
  const opened = (): boolean => s.docker.calls().some((call) => call.includes(' exec '))
  for (let i = 0; i < 500 && !opened() && code === undefined; i++) await new Promise((resolve) => setTimeout(resolve, 20))
  got.channel.close()
  assert.ok(opened(), `열지 않았어요 ${code}`)
})

test('재배포의 끝을 못 본 까닭마다 말이 다르다', () => {
  assert.equal(composeUnseen({}).title, '연결이 끊겨 끝을 보지 못했어요')
  assert.deepEqual(composeUnseen({ unseen: 'late' }), { title: '오래 걸려 끝을 보지 못했어요', next: '서버에서는 끝까지 해요. 목록에서 확인해 주세요' })
  assert.deepEqual(composeUnseen({ unseen: 'noend' }), { title: '끝을 보지 못했어요', next: '목록에서 확인해 주세요' })
})

// 멈춘 컨테이너 삭제: rm 하나뿐, 상태마다, 그사이 켜짐, 두 번 누르기, 끝을 모름, 비밀번호, 지운 것의 기록, 확인 창의 글
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { containerChangeScript } from '../../src/main/commands/containers/common/change'
import { saidOf } from '../../src/main/containers/reader'
import { createContainersWatch } from '../../src/main/containers/watch'
import { createContainerViews } from '../../src/main/ipc/containerHandlers'
import type { CommandEntry } from '../../src/main/log/record'
import { createRemovedContainers } from '../../src/main/store/removedContainers'
import { removeText } from '../../src/renderer/src/features/containers/rules'
import type { Container } from '../../src/shared/models/containers'
import { removable } from '../../src/shared/rules/containers'
import { tempDir } from '../helpers/temp'
import { listed, setup, skip } from './setup'
import { ID, line } from './samples'

const stopped = (n: number): string => line(n, { state: 'exited', finished: '2026-12-31T02:00:00Z' })

test('글은 rm과 번호뿐이다. -f, -v, --link는 붙지 않고 분류는 위험', () => {
  const places = { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/var/run/docker.sock', owners: [0] }
  const { script, risk, label } = containerChangeScript('/x/docker', 'unix:///s', places, { change: 'remove', id: ID(1), name: 'web' })
  assert.match(script, new RegExp(`"\\$d" -H "\\$h" rm ${ID(1)} 2>&1`))
  assert.doesNotMatch(script, / rm -|--force|--volumes|--link/)
  assert.deepEqual([risk, label], ['danger', '컨테이너 삭제: web'])
  assert.deepEqual(['created', 'exited', 'dead', 'running', 'paused', 'restarting', 'removing', 'unknown'].filter((state) => removable({ state: state as never })), ['created', 'exited', 'dead'])
})

test('그사이 켜진 것을 docker가 거절하는 말', () => {
  for (const said of [
    'Error response from daemon: cannot remove container "/redis": container is running: stop the container before removing or force remove',
    'Error response from daemon: You cannot remove a running container 0123abc. Stop the container before attempting removal or force remove',
    'Error response from daemon: cannot remove container "/redis": container is paused and must be unpaused first',
    'Error response from daemon: You cannot remove a restarting container 0123abc'
  ])
    assert.equal(saidOf([said]), '켜져 있어서 지우지 못했어요', said)
})

test('IPC: 모양이 아닌 번호와 모르는 서버는 넘기지 않는다', async () => {
  const passed: unknown[] = []
  const views = createContainerViews({ containers: () => ({ remove: async (...args: unknown[]) => (passed.push(args), { state: 'done' }) }) as never, servers: () => ['a'], visible: () => true, send: () => {} })
  for (const bad of [['a', 'abc'], ['z', ID(1)], ['a', [ID(1)]], ['a', `${ID(1)} -f`]]) assert.deepEqual(await views.remove(bad[0], bad[1]), { state: 'failed' })
  assert.equal(passed.length, 0)
  assert.deepEqual(await views.remove('a', ID(1)), { state: 'done' })
})

async function watching(t: TestContext, first: string, options: Parameters<typeof setup>[1] = {}, denied = false) {
  const recorded: CommandEntry[] = []
  const s = await setup(t, { mode: 'nopasswd', record: { record: (entry) => void recorded.push(entry) }, ...options })
  s.docker.install()
  if (denied) s.docker.put('denied')
  listed(s.docker, first)
  const removed: string[] = []
  const at = { server: s.server as typeof s.server | undefined }
  const watch = createContainersWatch({
    servers: () => (at.server ? ['a'] : []),
    server: () => at.server,
    connection: () => s.connection,
    info: () => ({ os: 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    admin: s.admin,
    // 서버가 바뀌면 reader를 버리고 새로 만든다. 시험에서는 하나를 닫지 않고 이어 쓴다
    reader: () => ({ ...s.reader, close: () => {} }),
    refreshSec: () => 3600,
    normalMin: () => 60,
    changed: () => {},
    removed: (_, container) => void removed.push(container.name)
  })
  t.after(() => watch.stop())
  watch.want('a', 'tab', () => true)
  await watch.refresh('a')
  const names = () => watch.view('a').containers?.map((c) => c.name)
  const commands = () => recorded.filter((entry) => entry.command.startsWith('docker '))
  return { ...s, at, watch, removed, names, commands }
}

for (const denied of [false, true]) {
  const mode = denied ? 'sudo' : 'user'

  test(`${mode}: 삭제가 되면 다시 읽은 목록에서 빠지고, 두 번 눌러도 한 번만`, { skip }, async (t) => {
    const s = await watching(t, stopped(1), {}, denied)
    s.docker.put('change-sleep', '1')
    s.docker.put('after-rm', '')
    const first = s.watch.remove('a', ID(1))
    assert.deepEqual(s.watch.view('a').busy, { [ID(1)]: 'remove' })
    // 미리 지우지 않는다
    assert.deepEqual(s.names(), ['app-1'])
    assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'busy' })
    assert.deepEqual(await s.watch.change('a', ID(1), 'start'), { state: 'busy' })
    assert.deepEqual(await first, { state: 'done' })
    assert.deepEqual(s.names(), [])
    assert.deepEqual(s.removed, ['app-1'])
    assert.deepEqual(s.docker.changes(), [`rm ${ID(1)}`])
    assert.deepEqual(s.commands().map(({ requester, risk, label, command, result }) => [requester, risk, label, command, result]), [['user', 'danger', `${denied ? '관리자 권한으로 ' : ''}컨테이너 삭제: app-1`, `docker rm ${ID(1).slice(0, 12)}`, 'ok']])
  })

  test(`${mode}: 그사이 켜졌으면 docker가 거절하고 적지 않는다`, { skip }, async (t) => {
    const s = await watching(t, stopped(1), {}, denied)
    s.docker.put('change-err', 'Error response from daemon: cannot remove container "/app-1": container is running: stop the container before removing or force remove\n')
    assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'failed', message: '켜져 있어서 지우지 못했어요' })
    assert.deepEqual(s.removed, [])
    assert.equal(s.watch.view('a').busy, undefined)
  })
}

test('도는 것, 잠깐 멈춘 것, 목록에 없는 것은 서버에 보내지 않는다', { skip }, async (t) => {
  const s = await watching(t, line(1))
  assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'failed', message: '먼저 정지해 주세요' })
  listed(s.docker, line(1, { state: 'paused' }))
  await s.watch.refresh('a')
  assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'failed', message: '먼저 정지해 주세요' })
  assert.deepEqual(await s.watch.remove('a', ID(2)), { state: 'failed', message: '그사이 없어진 컨테이너예요' })
  assert.deepEqual(s.docker.changes(), [])
  assert.deepEqual(s.removed, [])
})

test('compose를 재배포하는 스택의 것은 지우지 않는다', { skip }, async (t) => {
  const s = await watching(t, line(1, { state: 'exited', project: 'p', service: 'web' }))
  s.watch.mark('a', 'p', 'running')
  assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'busy' })
  assert.deepEqual(s.docker.changes(), [])
})

test('끝을 모르면 모름이고, 다음 목록에서 없어졌을 때 한 번 적는다', { skip }, async (t) => {
  const s = await watching(t, stopped(1), { timeouts: { changeMs: 1200 } })
  s.docker.put('change-sleep', '6')
  assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'unknown' })
  assert.deepEqual(s.removed, [])
  listed(s.docker)
  await s.watch.refresh('a')
  await s.watch.refresh('a')
  assert.deepEqual(s.removed, ['app-1'])
})

test('끝을 모르는 사이에 서버의 주소나 계정이 바뀌면 적지 않는다', { skip }, async (t) => {
  for (const over of [{ host: 'localhost' }, { user: 'other' }]) {
    const s = await watching(t, stopped(1), { timeouts: { changeMs: 1200 } })
    s.docker.put('change-sleep', '6')
    assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'unknown' })
    listed(s.docker)
    s.at.server = { ...s.server, ...over }
    s.watch.sync()
    await s.watch.refresh('a')
    assert.deepEqual(s.names(), [])
    assert.deepEqual(s.removed, [], JSON.stringify(over))
  }
})

for (const [how, changeMs] of [['된 것', 20_000], ['끝을 모르는 것', 1200]] as const) {
  test(`도는 중에 서버를 목록에서 지우면 ${how}도 적지 않는다`, { skip }, async (t) => {
    const s = await watching(t, stopped(1), { timeouts: { changeMs } })
    s.docker.put('change-sleep', changeMs > 2000 ? '0.6' : '6')
    const removing = s.watch.remove('a', ID(1))
    for (let i = 0; i < 500 && !s.docker.changes().length; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    s.at.server = undefined
    s.watch.sync()
    await removing
    assert.deepEqual(s.removed, [])
  })
}

test('비밀번호가 필요하면 sudo를 띄우지 않고 묻는다. 받은 뒤에는 된다', { skip }, async (t) => {
  const s = await watching(t, stopped(1), { mode: 'password' }, true)
  assert.ok((await s.watch.unlock('a', Buffer.from(s.sudo.password))).ok)
  s.admin.forget('a')
  assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'password' })
  assert.deepEqual(s.docker.changes(), [])
  assert.ok((await s.watch.unlock('a', Buffer.from(s.sudo.password))).ok)
  s.docker.put('after-rm', '')
  assert.deepEqual(await s.watch.remove('a', ID(1)), { state: 'done' })
  assert.deepEqual(s.removed, ['app-1'])
})

const box = (over: Partial<Container> = {}): Container => ({ id: ID(1), name: 'redis', image: 'redis:7', state: 'exited', exitCode: 0, oomKilled: false, restarts: 0, restartPolicy: 'always', hostNetwork: false, networks: ['n'], ports: [{ container: 6379, proto: 'tcp' }], mounts: [{ type: 'volume', name: 'redis-data', source: '/v', target: '/data', rw: true }, { type: 'volume', name: ID(9), source: '/a', target: '/tmp', rw: true }], ...over })
const composed = (project = 'p', over: Partial<NonNullable<Container['compose']>> = {}) => ({ project, service: 'redis', workingDir: '/home/me/app', configFiles: ['/home/me/app/docker-compose.yml'], dependsOn: [], oneoff: false, ...over })

test('지운 것의 기록: 정한 칸만, 서버마다 상한까지, 서버를 지우면 같이', async () => {
  const path = join(tempDir(), 'removed.json')
  let time = 0
  const make = () => createRemovedContainers({ path, max: 2, report: () => assert.fail('읽기 문제'), now: () => ++time })
  const records = make()
  // 목록의 것에 다른 칸이 끼어도 옮기지 않는다
  await records.add('a', { ...box({ compose: composed() }), env: ['TOKEN=hunter2'], command: 'run --password hunter2' } as Container)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    version: 1,
    servers: { a: [{ name: 'redis', image: 'redis:7', compose: { project: 'p', service: 'redis', files: ['/home/me/app/docker-compose.yml'], workingDir: '/home/me/app' }, ports: box().ports, mounts: box().mounts, networks: ['n'], restartPolicy: 'always', removedAt: 1 }] }
  })
  await Promise.all([records.add('a', box({ name: 'two' })), records.add('a', box({ name: 'three' })), records.add('b', box())])
  assert.deepEqual(make().list('a').map((one) => one.name), ['two', 'three'])
  await records.forget('a')
  await records.forget('없는 서버')
  assert.deepEqual([make().list('a').length, make().list('b').length], [0, 1])
})

test('지운 것의 기록: 못 읽는 파일은 덮어쓰지 않고 옮겨 둔다', () => {
  const path = join(tempDir(), 'removed.json')
  writeFileSync(path, '{"version":1,"servers":3}')
  const problems: unknown[] = []
  assert.deepEqual(createRemovedContainers({ path, max: 2, report: (one) => void problems.push(one) }).list('a'), [])
  assert.equal(problems.length, 1)
})

test('확인 창의 글: 남는 볼륨, compose의 마지막인지, compose가 아닌 것', () => {
  const head = '컨테이너 안에만 있던 파일과 로그는 되돌릴 수 없어요.'
  const alone = box()
  assert.deepEqual(removeText(alone, [alone], 'me', false), [head, '볼륨은 남아요: redis-data 외 1개', '[다시 켜기]에서 다시 띄울 수 있어요. 환경변수 값은 기억하지 않아요'])
  const last = box({ mounts: [], compose: composed() })
  assert.deepEqual(removeText(last, [last, box({ id: ID(2), compose: composed('other') })], 'me', false), [head, '이미지는 남아요', '이 스택의 마지막 컨테이너라 목록에서 스택도 사라져요. [다시 켜기]에서 다시 띄울 수 있어요: ~/app/docker-compose.yml'])
  assert.equal(removeText(last, [last, box({ id: ID(2), compose: composed() })], 'me', false)[2], 'compose 재배포를 누르면 다시 생겨요')
  assert.equal(removeText(last, [last], 'me', true)[2], '같은 스택의 다른 컨테이너를 다 확인하지 못했어요')
  const oneoff = box({ compose: composed('p', { oneoff: true }) })
  assert.equal(removeText(oneoff, [oneoff], 'me', false)[2], '다시 켜려면 처음 띄운 명령으로 새로 만들어야 해요')
})

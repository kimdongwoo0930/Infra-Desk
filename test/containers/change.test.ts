// 시작·정지·재시작: 세 낱말만, 목록에 있는 것만, 하는 중, 안 됨·모름, 비밀번호, 하는 동안의 잠금
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { containerChangeScript, readChange } from '../../src/main/commands/containers/common/change'
import { WORDS } from '../../src/main/commands/containers/common/session'
import { saidOf } from '../../src/main/containers/reader'
import { createContainersWatch } from '../../src/main/containers/watch'
import type { CommandEntry } from '../../src/main/log/record'
import { createContainerViews } from '../../src/main/ipc/containerHandlers'
import type { ContainerChange, ContainersView } from '../../src/shared/models/containers'
import { carriesAccess, changesOf, neededBy } from '../../src/shared/rules/containers'
import { listed, setup, skip } from './setup'
import { ID, line } from './samples'

test('글은 세 낱말과 16진수 64자로만 만들어진다. 읽는 통로의 낱말은 그대로', () => {
  // 글만 본다. 가짜 docker는 Windows에서 만들지 못한다
  const places = { dirs: ['/usr/bin'], system: ['/usr/bin'], rootSocket: '/var/run/docker.sock', owners: [0] }
  const make = (change: string, id: string): string => containerChangeScript('/x/docker', 'unix:///s', places, { change: change as ContainerChange, id, name: 'web' }).script
  for (const change of ['start', 'stop', 'restart']) assert.match(make(change, ID(1)), new RegExp(`"\\$d" -H "\\$h" ${change} ${ID(1)} `))
  for (const change of ['rm', 'kill', 'pause', 'stop; rm -rf /', 'toString', '__proto__']) assert.throws(() => make(change, ID(1)), change)
  for (const id of ['abc', `${ID(1)} x`, `${ID(1)}\n`, '$(reboot)', ID(1).slice(1)]) assert.throws(() => make('stop', id), id)
  assert.deepEqual([...WORDS], ['list', 'stats'])
})

test('답: 끝까지 오지 않은 것은 모름, docker의 말은 두 줄', () => {
  assert.equal(readChange('@@infradesk:begin\nrc 0\n'), undefined)
  assert.deepEqual(readChange('hello\n@@infradesk:begin\nrc 1\nError: x\n@@infradesk:end\n'), { code: 1, said: ['Error: x'] })
  assert.equal(saidOf(['Error response from daemon: driver failed programming external connectivity: Bind for 0.0.0.0:80 failed: port is already allocated']), '80번 포트를 이미 쓰고 있어요')
  assert.equal(saidOf(['Error: listen tcp4 0.0.0.0:8080: bind: address already in use']), '8080번 포트를 이미 쓰고 있어요')
  assert.equal(saidOf(['Error response from daemon: No such container: abc']), '그사이 없어진 컨테이너예요')
  assert.equal(saidOf(['a\x1b[31mred', 'b', 'c']), 'ared\nb…')
  assert.equal(saidOf([]), undefined)
})

test('상태마다 할 수 있는 것, 필요로 하는 것, 접속하는 길', () => {
  const of = (state: string): ContainerChange[] => changesOf({ state: state as never })
  assert.deepEqual(['running', 'paused', 'restarting', 'exited', 'created', 'removing', 'unknown'].map(of), [['restart', 'stop'], ['restart', 'stop'], ['stop'], ['start'], ['start'], [], []])
  const box = (id: string, service: string, state: string, ...on: string[]) => ({ id, name: service, state, compose: { project: 'p', service, configFiles: [], oneoff: false, dependsOn: on.map((s) => ({ service: s, condition: '' })) } }) as never
  const redis = box('1', 'redis', 'running')
  assert.deepEqual(neededBy(redis, [redis, box('2', 'api', 'running', 'redis'), box('3', 'worker', 'exited', 'redis'), box('4', 'web', 'running', 'api')]).map((c) => c.name), ['api'])
  assert.ok(carriesAccess({ image: 'tailscale/tailscale:latest' }) && carriesAccess({ image: 'ghcr.io/x/WireGuard' }))
  assert.ok(!carriesAccess({ image: 'nginx' }))
})

test('IPC: 모르는 낱말과 모양이 아닌 번호는 넘기지 않는다', async () => {
  const passed: unknown[] = []
  const views = createContainerViews({ containers: () => ({ change: async (...args: unknown[]) => (passed.push(args), { state: 'done' }) }) as never, servers: () => ['a'], visible: () => true, send: () => {} })
  for (const bad of [['a', ID(1), 'rm'], ['a', ID(1), 'toString'], ['a', 'abc', 'stop'], ['z', ID(1), 'stop'], ['a', ID(1), ['stop']]]) assert.deepEqual(await views.change(bad[0], bad[1], bad[2]), { state: 'failed' })
  assert.equal(passed.length, 0)
  assert.deepEqual(await views.change('a', ID(1), 'stop'), { state: 'done' })
})

const stopped = (n: number): string => line(n, { state: 'exited', finished: '2026-12-31T02:00:00Z' })

async function watching(t: TestContext, options: Parameters<typeof setup>[1] = {}, denied = false) {
  // 앱이 사용자가 한 일을 적는 곳(된 것도)
  const recorded: CommandEntry[] = []
  const s = await setup(t, { mode: 'nopasswd', record: { record: (entry) => void recorded.push(entry) }, ...options })
  s.docker.install()
  if (denied) s.docker.put('denied')
  listed(s.docker, line(1))
  const views: ContainersView[] = []
  const watch = createContainersWatch({
    servers: () => ['a'],
    server: () => s.server,
    connection: () => s.connection,
    info: () => ({ os: 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    admin: s.admin,
    reader: () => s.reader,
    refreshSec: () => 3600,
    normalMin: () => 60,
    changed: () => void views.push(watch.view('a'))
  })
  t.after(() => watch.stop())
  watch.want('a', 'tab', () => true)
  await watch.refresh('a')
  /** 명령 기록의 바꾼 줄 */
  const changes = () => recorded.filter((entry) => entry.command.startsWith('docker '))
  const state = () => watch.view('a').containers?.[0]?.state
  return { ...s, watch, views, changes, state }
}

for (const denied of [false, true]) {
  const mode = denied ? 'sudo' : 'user'

  test(`${mode}: 정지가 되면 다시 읽은 것이 상태이고, 하는 중에는 한 번만`, { skip }, async (t) => {
    const s = await watching(t, {}, denied)
    assert.equal(s.state(), 'running')
    s.docker.put('change-sleep', '1')
    s.docker.put('after-stop', `${stopped(1)}\n`)
    const first = s.watch.change('a', ID(1), 'stop')
    assert.deepEqual(s.watch.view('a').busy, { [ID(1)]: 'stop' })
    // 미리 바뀐 것처럼 보이지 않는다
    assert.equal(s.state(), 'running')
    assert.deepEqual(await s.watch.change('a', ID(1), 'restart'), { state: 'busy' })
    assert.deepEqual(await first, { state: 'done' })
    assert.equal(s.state(), 'exited')
    assert.equal(s.watch.view('a').busy, undefined)
    assert.deepEqual(s.docker.changes(), [`stop ${ID(1)}`])
    // '하는 중'을 풀기 전에 새 상태가 나간다
    assert.ok(s.views.some((view) => view.busy && view.containers?.[0]?.state === 'exited'))
    assert.match(s.docker.calls().findLast((call) => call.includes(' stop '))!, new RegExp(`^${denied ? '1' : 'user'}\\|`))
    assert.deepEqual(s.changes().map(({ requester, risk, label, command, result, exit }) => [requester, risk, label, command, result, exit]), [['user', 'change', `${denied ? '관리자 권한으로 ' : ''}컨테이너 정지: app-1`, `docker stop ${ID(1).slice(0, 12)}`, 'ok', 0]])
  })

  test(`${mode}: docker가 안 된다고 하면 그 말을 주고 기록에는 남기지 않는다`, { skip }, async (t) => {
    const s = await watching(t, {}, denied)
    s.docker.put('change-err', 'Error response from daemon: Bind for 0.0.0.0:80 failed: port is already allocated SECRET-ERROR\n')
    assert.deepEqual(await s.watch.change('a', ID(1), 'start'), { state: 'failed', message: '80번 포트를 이미 쓰고 있어요' })
    assert.equal(s.changes()[0]!.exit, 1)
    assert.ok(!JSON.stringify([s.logged, s.changes()]).includes('SECRET-ERROR'))
    assert.equal(s.watch.view('a').busy, undefined)
  })

  test(`${mode}: 하는 중에 화면을 잠가도 끝까지 한다`, { skip }, async (t) => {
    const s = await watching(t, {}, denied)
    s.docker.put('change-sleep', '1.5')
    const running = s.watch.change('a', ID(1), 'stop')
    await sleep(500)
    s.watch.lockScreen()
    assert.deepEqual(await running, { state: 'done' })
    assert.deepEqual(s.docker.changes(), [`stop ${ID(1)}`])
    assert.equal(s.changes()[0]!.result, 'ok')
    assert.equal(s.watch.view('a').busy, undefined)
  })
}

test('시간을 넘기면 실패가 아니라 모름', { skip }, async (t) => {
  const s = await watching(t, { timeouts: { changeMs: 1200 } })
  s.docker.put('change-sleep', '6')
  assert.deepEqual(await s.watch.change('a', ID(1), 'stop'), { state: 'unknown' })
  assert.equal(s.changes()[0]!.result, 'timeout')
  assert.equal(s.watch.view('a').busy, undefined)
})

test('시작했는데 다시 읽으니 꺼져 있으면 알린다', { skip }, async (t) => {
  const s = await watching(t)
  s.docker.put('after-start', `${line(1, { state: 'exited', exit: 1 })}\n`)
  assert.deepEqual(await s.watch.change('a', ID(1), 'start'), { state: 'exited' })
})

test('비밀번호가 필요하면 sudo를 띄우지 않고 묻는다. 받은 뒤에는 된다', { skip }, async (t) => {
  const s = await watching(t, { mode: 'password' }, true)
  assert.equal(s.watch.view('a').problem?.state, 'denied')
  // 앞의 목록이 있어야 누를 수 있다
  assert.ok((await s.watch.unlock('a', Buffer.from(s.sudo.password))).ok)
  s.admin.forget('a')
  const launched = s.launched().length
  assert.deepEqual(await s.watch.change('a', ID(1), 'stop'), { state: 'password' })
  assert.equal(s.launched().length, launched)
  assert.deepEqual(s.docker.changes(), [])
  assert.ok((await s.watch.unlock('a', Buffer.from(s.sudo.password))).ok)
  assert.deepEqual(await s.watch.change('a', ID(1), 'stop'), { state: 'done' })
  assert.deepEqual(s.docker.changes(), [`stop ${ID(1)}`])
  assert.ok(!JSON.stringify(s.logged).includes(s.sudo.password))
})

test('목록에 없는 번호는 서버에 보내지 않는다', { skip }, async (t) => {
  const s = await watching(t)
  assert.deepEqual(await s.watch.change('a', ID(2), 'stop'), { state: 'failed', message: '그사이 없어진 컨테이너예요' })
  assert.deepEqual(s.docker.changes(), [])
})

test('재배포하는 동안은 다시 만들거나 시작하는 서비스만 하는 중이고, 모르면 모두', { skip }, async (t) => {
  const s = await watching(t)
  listed(s.docker, line(1, { project: 'p', service: 'web' }), line(2, { project: 'p', service: 'db' }))
  await s.watch.refresh('a')
  s.watch.mark('a', 'p', 'running', ['web'])
  assert.deepEqual(s.watch.view('a').busy, { [ID(1)]: 'redeploy' })
  s.watch.mark('a', 'p', 'running')
  assert.deepEqual(s.watch.view('a').busy, { [ID(1)]: 'redeploy', [ID(2)]: 'redeploy' })
  s.watch.mark('a', 'p', 'done')
  assert.equal(s.watch.view('a').busy, undefined)
})

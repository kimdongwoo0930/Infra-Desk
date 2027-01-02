// 바로 꺼진 것의 기억: 켜진 채 오래 보였거나 앱에서 켰으면 [지우고 다시 띄우기]의 것이 아니다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { containerCrashForgetMs, containerCrashKeepMs, containerRunRecheckMs } from '../../src/main/config/containers'
import type { ContainerReader } from '../../src/main/containers/reader'
import { createContainersWatch } from '../../src/main/containers/watch'
import type { Container, ContainerState } from '../../src/shared/models/containers'

const ID = 'a'.repeat(64)
const spec = { name: 'web', ports: [], mounts: [], env: [], networks: [], restart: 'no' as const, command: '' }

function ready() {
  let now = 0
  /** 잠든 시간. 벽시계만 흐른다 */
  let slept = 0
  let state: ContainerState = 'exited'
  let startedAt = 1
  const replaced: unknown[] = []
  const container = (): Container => ({ id: ID, name: 'web', image: 'a:1', state, startedAt, exitCode: 1, oomKilled: false, restarts: 0, restartPolicy: 'no', hostNetwork: false, networks: [], ports: [], mounts: [] })
  const reader = {
    close: () => {},
    release: () => {},
    list: async () => ({ state: 'ok', containers: [container()] }),
    create: async (run: { replace?: unknown }) => (replaced.push(run.replace), { state: 'done', id: ID, startedAt: '2027-01-01T00:00:00Z' }),
    change: async () => ({ state: 'done' })
  } as unknown as ContainerReader
  const watch = createContainersWatch({
    servers: () => ['a'],
    server: () => ({ id: 'a', name: 'a', host: '127.0.0.1', port: 22, user: 'u' }) as never,
    connection: () => connection as never,
    info: () => ({ os: 'Linux' }) as never,
    admin: { touch: () => {} } as never,
    reader: () => reader,
    refreshSec: () => 5,
    normalMin: () => 5,
    changed: () => {},
    clock: {
      now: () => now + slept,
      mono: () => now,
      after: (ms, work) => {
        // 띄운 뒤와 켠 뒤의 확인만 바로 넘긴다
        if (ms <= containerRunRecheckMs) queueMicrotask(work)
        return () => {}
      }
    }
  })
  const connection = {}
  return {
    watch,
    replaced,
    pass: (ms: number) => void (now += ms),
    sleep: (ms: number) => void (slept += ms),
    see: async (next: ContainerState, later = 0, at = startedAt) => {
      now += later
      state = next
      startedAt = at
      await watch.reread('a')
    },
    run: (replace?: string) => watch.run('a', { spec, image: 'a:1', ...(replace && { replace }) }, Buffer.alloc(0), 'docker run'),
    kept: () => watch.view('a').replaceable
  }
}

test('바로 꺼진 것은 지우고 다시 띄울 수 있고, 만들 때의 시작한 때를 같이 보낸다', async (t) => {
  const s = ready()
  t.after(() => s.watch.stop())
  assert.deepEqual(await s.run(), { state: 'exited', id: ID })
  assert.deepEqual(s.kept(), [ID])
  await s.run(ID)
  assert.deepEqual(s.replaced.at(-1), { id: ID, startedAt: '2027-01-01T00:00:00Z' })
})

test('몇 초만 켜져 보인 것은 두고, 켜진 채 10초 넘게 보이면 뺀다', async (t) => {
  const s = ready()
  t.after(() => s.watch.stop())
  await s.run()
  await s.see('running', 0, 5)
  await s.see('running', containerCrashForgetMs - 1)
  assert.deepEqual(s.kept(), [ID])
  await s.see('restarting', 1)
  await s.see('running', 0, 9)
  await s.see('running', containerCrashForgetMs)
  assert.equal(s.kept(), undefined)
  const before = s.replaced.length
  assert.equal((await s.run(ID)).state, 'failed')
  assert.equal(s.replaced.length, before, '서버에 보내지 않는다')
})

for (const change of ['start', 'restart'] as const)
  test(`앱에서 ${change}한 것은 뺀다`, async (t) => {
    const s = ready()
    t.after(() => s.watch.stop())
    await s.run()
    await s.watch.change('a', ID, change)
    assert.equal(s.kept(), undefined)
    assert.equal((await s.run(ID)).state, 'failed')
  })

for (const state of ['restarting', 'exited'] as const)
  for (const how of ['pass', 'sleep'] as const)
    test(`${state}: 30분 안이면 지우고, 지나면 지우지 않는다(${how === 'sleep' ? '잠자기를 끼고' : '깨어 있는 채'})`, async (t) => {
      const s = ready()
      t.after(() => s.watch.stop())
      await s.run()
      s[how](containerCrashKeepMs - containerRunRecheckMs - 1)
      await s.see(state)
      assert.deepEqual(s.kept(), [ID])
      s[how](containerRunRecheckMs + 1)
      await s.see(state)
      assert.equal(s.kept(), undefined)
      const before = s.replaced.length
      const result = await s.run(ID)
      assert.equal(result.state, 'failed')
      assert.ok('restarted' in result && result.restarted, '칸은 보통의 [띄우기]로')
      assert.equal(s.replaced.length, before, '서버에 보내지 않는다')
    })

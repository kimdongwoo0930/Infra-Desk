// 컨테이너를 읽는 때: 가짜 시계와 가짜 reader. 서버에는 아무것도 보내지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import type { ContainerReader } from '../../src/main/containers/reader'
import { createContainersWatch } from '../../src/main/containers/watch'
import { SudoError } from '../../src/main/ssh/admin/sudo'
import type { VerifiedConnection } from '../../src/main/ssh/connection/client'
import type { Container, ContainerList, ContainerUsages } from '../../src/shared/models/containers'
import type { Server } from '../../src/shared/models/server'

const box = (id: string, state: Container['state'] = 'running'): Container => ({ id, name: id, image: 'i', state, exitCode: 0, oomKilled: false, restarts: 0, restartPolicy: '', hostNetwork: false, networks: [], ports: [], mounts: [] })
const listOf = (...containers: Container[]): ContainerList => ({ state: 'ok', client: '29', server: '29', root: false, containers })

function setup() {
  let time = 0
  const timers: { due: number; work: () => void; live: boolean }[] = []
  /** 부른 것과 그때 */
  const calls: string[] = []
  const state = {
    list: listOf(box('a'), box('b', 'exited')) as ContainerList,
    usage: { state: 'ok', usage: [{ id: 'a', cpuPercent: 1 }] } as ContainerUsages,
    /** 목록에 걸리는 시간 */
    listMs: 0,
    unlock: (async () => ({ state: 'ok' })) as ContainerReader['unlock'],
    valid: true,
    connection: {} as VerifiedConnection | undefined,
    server: { id: 'a', name: 'n', host: 'h', port: 22, user: 'u' } as Server,
    visible: true,
    made: 0
  }
  const watch = createContainersWatch({
    servers: () => ['a'],
    server: () => state.server,
    connection: () => state.connection,
    info: () => ({ os: 'Ubuntu 24.04', arch: 'x86_64', hostname: 'h' }),
    admin: { touch: () => void calls.push('touch'), receive: () => ({ valid: () => state.valid, done: () => {} }) },
    reader: () => {
      state.made++
      return {
        list: async () => {
          calls.push(`list@${time}`)
          time += state.listMs
          return state.list
        },
        usage: async () => (calls.push(`usage@${time}`), state.usage),
        unlock: (password: Buffer, wanted: () => boolean) => state.unlock(password, wanted),
        logs: async () => ({ state: 'gone' as const }) as never,
        change: async () => ({ state: 'done' as const }),
        find: async () => undefined,
        composeRead: async () => ({ state: 'failed' as const }),
        composeName: async () => ({ state: 'failed' as const }),
        composeOverride: async () => ({ state: 'failed' as const }),
        images: async () => undefined, imageLabels: async () => undefined, revival: async () => undefined, runLook: async () => ({ state: 'failed' }), create: async () => ({ state: 'failed' }), pull: async () => ({ state: 'failed' }), attach: async () => ({ state: 'failed' }),
        composeFiles: async () => ({ state: 'failed' as const }),
        composeHash: async () => ({ state: 'failed' as const }),
        composeUp: async () => ({ state: 'failed' as const }),
        shell: async () => ({ state: 'gone' as const }) as never,
    env: async () => ({ state: 'gone' as const }),
        proofKind: async () => 'confirm' as const,
        prove: async () => 'ok' as const,
        release: (why?: string) => void calls.push(`release:${why}`),
        close: (why?: string) => void calls.push(`close:${why}`)
      } satisfies ContainerReader
    },
    refreshSec: () => 5,
    normalMin: () => 5,
    changed: () => {},
    clock: {
      now: () => 1_000_000 + time,
      mono: () => time,
      after(ms, work) {
        const timer = { due: time + ms, work, live: true }
        timers.push(timer)
        return () => void (timer.live = false)
      }
    }
  })
  /** ms 동안 때가 된 것을 차례로 돌린다 */
  async function pass(ms: number): Promise<void> {
    const end = time + ms
    for (;;) {
      for (let i = 0; i < 5; i++) await settle()
      const next = timers.filter((timer) => timer.live && timer.due <= end).sort((x, y) => x.due - y.due)[0]
      if (!next) break
      next.live = false
      time = Math.max(time, next.due)
      next.work()
    }
    time = Math.max(time, end)
  }
  const want = (kind: 'tab' | 'summary') => watch.want('a', kind, () => state.visible)
  const took = (): string[] => calls.splice(0)
  return { watch, state, pass, want, took }
}

const reads = (calls: string[]): string[] => calls.filter((call) => call.includes('@'))

test('탭을 보면 목록 다음에 사용량을 바로 읽고, 시작한 때부터 세어 5초마다', async () => {
  const { pass, want, took, watch } = setup()
  want('tab')
  await pass(0)
  assert.deepEqual(reads(took()), ['list@0', 'usage@0'])
  await pass(4999)
  assert.deepEqual(reads(took()), [])
  await pass(5001)
  assert.deepEqual(reads(took()), ['list@5000', 'usage@5000', 'list@10000', 'usage@10000'])
  const view = watch.view('a')
  assert.equal(view.containers?.length, 2)
  assert.deepEqual(Object.keys(view.usage!), ['a'])
})

test('늦은 서버는 목록에 걸린 시간만큼 쉰다', async () => {
  const { pass, want, took, state } = setup()
  state.listMs = 8000
  want('tab')
  await pass(0)
  took()
  await pass(7999)
  assert.deepEqual(reads(took()), [])
  await pass(1)
  assert.deepEqual(reads(took()), ['list@16000', 'usage@24000'])
})

test('개요만 보면 목록만 평소 간격으로. 오래 쉬게 되면 통로를 닫고, 얼마 안 돼 다시 열면 읽지 않는다', async () => {
  const { pass, want, took } = setup()
  const stop = want('summary')
  await pass(0)
  let calls = took()
  assert.deepEqual(reads(calls), ['list@0'])
  assert.ok(calls.includes('release:다음 읽기까지 오래 걸림'))
  stop()
  await pass(30_000)
  want('summary')
  await pass(0)
  assert.deepEqual(reads(took()), [])
  await pass(270_000)
  calls = took()
  assert.deepEqual(reads(calls), ['list@300000'])
})

test('탭을 떠나면 멈추고 1분 뒤 통로를 닫는다. 돌아오면 바로', async () => {
  const { pass, want, took, state, watch } = setup()
  const stop = want('tab')
  await pass(0)
  took()
  state.visible = false
  watch.poke('a')
  await pass(59_999)
  assert.deepEqual(took(), [])
  await pass(1)
  assert.deepEqual(took(), ['release:보는 사람이 없음'])
  state.visible = true
  watch.poke('a')
  await pass(0)
  assert.deepEqual(reads(took()), ['list@60000', 'usage@60000'])
  stop()
})

test('읽을 수 없으면 1분마다 다시 알아보고, [다시 확인]은 바로', async () => {
  const { pass, want, took, state, watch } = setup()
  state.list = { state: 'down' }
  want('tab')
  await pass(0)
  assert.deepEqual(reads(took()), ['list@0'])
  await pass(59_999)
  assert.deepEqual(reads(took()), [])
  await pass(1)
  assert.deepEqual(reads(took()), ['list@60000'])
  await watch.refresh('a')
  const calls = took()
  assert.ok(calls.includes('touch'))
  assert.deepEqual(reads(calls), ['list@60000'])
})

test('읽다가 실패하면 앞의 목록에 까닭을 얹고, docker가 없어지면 목록을 버린다', async () => {
  const { pass, want, state, watch } = setup()
  want('tab')
  await pass(0)
  state.list = { state: 'failed', why: 'timeout' }
  await pass(5000)
  assert.equal(watch.view('a').containers?.length, 2)
  assert.deepEqual(watch.view('a').problem, { state: 'failed', why: 'timeout' })
  assert.equal(watch.view('a').readAt, 1_000_000)
  state.list = { state: 'podman' }
  await pass(5000)
  assert.deepEqual(watch.view('a'), { problem: { state: 'podman' } })
})

test('사라졌거나 멈춘 컨테이너의 사용량은 버린다', async () => {
  const { pass, want, state, watch } = setup()
  want('tab')
  await pass(0)
  state.list = listOf(box('a', 'exited'))
  await pass(5000)
  assert.equal(watch.view('a').usage, undefined)
})

test('연결이 끊기면 마지막 값으로 두고, 붙으면 새 reader로 처음부터', async () => {
  const { pass, want, state, watch, took } = setup()
  want('tab')
  await pass(0)
  took()
  state.connection = undefined
  watch.sync()
  assert.deepEqual(took(), ['close:연결이 바뀜'])
  assert.equal(watch.view('a').containers?.length, 2)
  assert.deepEqual(watch.view('a').problem, { state: 'failed', why: 'lost' })
  await pass(60_000)
  assert.deepEqual(took(), [])
  state.connection = {} as VerifiedConnection
  watch.sync()
  await pass(0)
  assert.equal(state.made, 2)
  assert.equal(watch.view('a').problem, undefined)
})

test('서버의 주소가 바뀌면 읽어 둔 것도 버린다', async () => {
  const { pass, want, state, watch, took } = setup()
  want('tab')
  await pass(0)
  took()
  state.server = { ...state.server, host: 'other' }
  state.connection = undefined
  watch.sync()
  assert.deepEqual(watch.view('a'), {})
})

test('잠자기와 화면 잠금: 닫고, 풀 때까지 읽지 않는다', async () => {
  const { pass, want, watch, took } = setup()
  want('tab')
  await pass(0)
  took()
  watch.sleep()
  watch.lockScreen()
  assert.deepEqual(took(), ['close:화면 잠금·잠자기·끄기'])
  watch.wake()
  watch.sync()
  await pass(60_000)
  assert.deepEqual(took(), [])
  watch.unlockScreen()
  await pass(0)
  assert.deepEqual(reads(took()), ['list@60000', 'usage@60000'])
})

test('비밀번호: 되면 목록을 읽어 돌려주고, 틀리면 까닭을 말한다. 그만뒀거나 잠기면 쓰지 않는다', async () => {
  const { pass, want, state, watch, took } = setup()
  want('tab')
  await pass(0)
  took()
  const password = (): Buffer => Buffer.from('secret')

  const given = password()
  const done = await watch.unlock('a', given)
  assert.ok(done.ok && done.value.containers?.length === 2, JSON.stringify(done))
  assert.deepEqual([...given], [0, 0, 0, 0, 0, 0])
  assert.ok(took().includes('touch'))

  state.unlock = async () => Promise.reject(new SudoError('wrong'))
  const wrong = await watch.unlock('a', password())
  assert.ok(!wrong.ok && wrong.message.includes('비밀번호'), JSON.stringify(wrong))

  state.unlock = async () => {
    watch.cancel('a')
    return { state: 'ok' }
  }
  assert.deepEqual(await watch.unlock('a', password()), { ok: false, code: 'failed', message: '그만뒀어요' })

  state.valid = false
  const locked = await watch.unlock('a', password())
  assert.ok(!locked.ok && locked.message.includes('잠겨서'), JSON.stringify(locked))
})

test('잠금이 풀린 소식을 놓쳐도 main이 누름을 보면 푼다. 그 전의 [다시 확인]과 비밀번호는 아무것도 읽지 않는다', async () => {
  const { pass, want, watch, took } = setup()
  want('tab')
  await pass(0)
  watch.lockScreen()
  took()
  watch.poke('a')
  watch.sync()
  want('summary')
  await pass(60_000)
  assert.deepEqual(reads(took()), [])
  await watch.refresh('a')
  assert.ok(!(await watch.unlock('a', Buffer.from('x'))).ok)
  await pass(5000)
  assert.deepEqual(reads(took()), [])
  // 포커스가 있는 창의 진짜 누름(index.ts)
  watch.unlockScreen()
  await pass(5000)
  assert.ok(reads(took()).length >= 2)
})

test('[다시 확인]은 쉬는 중에도 해 보고, 도는 것이 있으면 겹쳐 하지 않는다', async () => {
  const { pass, want, watch, took } = setup()
  want('tab')
  await pass(0)
  took()
  await Promise.all([watch.refresh('a'), watch.refresh('a'), watch.refresh('a')])
  assert.equal(reads(took()).filter((call) => call.startsWith('list')).length, 1)
})

// 단계 진행기와 지금 있는 두 단계
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Lookup } from '../../../src/main/ssh/connection/lookup'
import { startCheck, type Step, type Steps } from '../../../src/main/ssh/check/runner'
import { checkSteps, type CheckStepOptions } from '../../../src/main/ssh/check/steps'
import type { ConnectionCheck } from '../../../src/shared/models/check'
import type { ServerDraft } from '../../../src/shared/models/server'
import { BANNER, closedPort, fakeNet, firstData, handles, practice, v4 } from '../../helpers/net'
import { until } from '../../helpers/pool'
import { NO_LOGIN } from '../../helpers/ssh-practice'

const draft: ServerDraft = {
  name: 'box',
  groupId: 'default',
  host: '127.0.0.1',
  port: 22,
  user: 'me',
  auth: { kind: 'password', saved: false },
  source: 'manual',
  password: 'hunter2-평문'
}
/** 지문 확인 앞의 두 단계만 */
function network(extra: Partial<CheckStepOptions> = {}): Steps {
  const { dns, port } = checkSteps({ os: 'mac', home: () => '/nonexistent', ...NO_LOGIN, ...extra })
  return { dns, port }
}
const states = (check: ConnectionCheck): string => check.steps.map((s) => s.state).join(' ')

test('진행기: 주소와 포트를 확인하고, 만들지 않은 단계는 통과시키지 않는다', async (t) => {
  const server = await practice(t)
  const seen: ConnectionCheck[] = []
  const before = handles()
  const check = await startCheck({
    draft: { ...draft, port: server.port },
    steps: network(),
    timeoutSec: 5,
    onChange: (c) => seen.push(c)
  }).done
  assert.equal(states(check), 'ok ok skipped skipped skipped')
  assert.equal(check.result, 'failed')
  assert.equal(check.steps[2]!.detail, '아직 확인할 수 없어요')
  assert.deepEqual(seen.map(states), [
    'running waiting waiting waiting waiting',
    'ok running waiting waiting waiting',
    'ok ok skipped skipped skipped'
  ])
  assert.doesNotMatch(JSON.stringify(seen), /hunter2|password":"/)
  // 서버가 닫힘을 보는 것은 조금 뒤다
  await until(() => server.sockets.size === 0 && handles() <= before, '남은 연결')
  assert.equal(handles(), before)
})

test('진행기: 모든 단계가 통과하면 ok이고, 뒤 단계가 연 연결에서 첫 데이터를 읽는다', async (t) => {
  const server = await practice(t)
  let banner = ''
  const steps: Steps = {
    ...network(),
    'host-key': async ({ found }) => {
      await sleep(30)
      banner = await firstData(found.connection!.release())
      return { state: 'ok', detail: '읽음' }
    },
    auth: async () => ({ state: 'ok', detail: '' }),
    facts: async () => ({ state: 'ok', detail: '' })
  }
  const check = await startCheck({ draft: { ...draft, port: server.port }, steps, timeoutSec: 5 }).done
  assert.deepEqual([check.result, banner], ['ok', BANNER])
  await until(() => server.sockets.size === 0, '서버에 남은 연결')
})

test('진행기: 단계마다 시간 초과와 취소. 끝나면 소켓과 타이머가 남지 않는다', async () => {
  const hang: Lookup = () => new Promise(() => {})
  for (const at of ['dns', 'port'] as const) {
    for (const how of ['timeout', 'cancel'] as const) {
      const net = fakeNet({ '127.0.0.2': {} })
      const lookup: Lookup = at === 'dns' ? hang : async () => [v4('127.0.0.2')]
      const before = handles()
      const running = startCheck({
        draft: { ...draft, host: 'box.local' },
        steps: network({ lookup, dial: net.dial }),
        timeoutSec: how === 'timeout' ? 0.05 : 30,
        onChange: (c) => {
          if (how === 'cancel' && c.steps.find((s) => s.id === at)!.state === 'running') setImmediate(() => running.cancel())
        }
      })
      const check = await running.done
      const rest = 'skipped skipped skipped'
      const name = `${at} ${how}`
      if (how === 'cancel') {
        assert.equal(check.result, 'cancelled', name)
        assert.equal(states(check), at === 'dns' ? `skipped skipped ${rest}` : `ok skipped ${rest}`, name)
      } else {
        assert.equal(check.result, 'failed', name)
        assert.equal(states(check), at === 'dns' ? `failed skipped ${rest}` : `ok failed ${rest}`, name)
        assert.match(check.steps.find((s) => s.state === 'failed')!.detail!, /0\.05초 동안/, name)
      }
      assert.ok(net.made.every((m) => m.socket.destroyed), name)
      await sleep(10)
      assert.equal(handles(), before, name)
    }
  }
})

test('진행기: 시작하기 전 취소, 알림 안에서의 취소, 신호를 무시하는 단계, 예외', async () => {
  let ran = 0
  const count: Steps = { dns: async () => (ran++, { state: 'ok', detail: '' }) }
  const early = startCheck({ draft, steps: count, timeoutSec: 5 })
  early.cancel()
  assert.deepEqual([(await early.done).result, ran], ['cancelled', 0])
  const inside = startCheck({ draft, steps: count, timeoutSec: 5, onChange: () => inside.cancel() })
  assert.deepEqual([(await inside.done).result, ran], ['cancelled', 0])

  const stuck = await startCheck({ draft, steps: { dns: () => new Promise(() => {}) }, timeoutSec: 0.02 }).done
  assert.deepEqual([stuck.result, stuck.steps[0]!.detail], ['failed', '0.02초 안에 끝나지 않았어요'])

  let closed = 0
  const before = handles()
  const broken = await startCheck({
    draft,
    steps: {
      dns: async ({ keep }) => (keep(() => closed++), { state: 'ok', detail: '' }),
      port: async () => Promise.reject(new Error(`boom ${draft.password}`))
    },
    timeoutSec: 5,
    onChange: () => {
      throw new Error('받는 쪽 오류')
    }
  }).done
  assert.deepEqual([states(broken), closed], ['ok failed skipped skipped skipped', 1])
  assert.equal(broken.steps[1]!.detail, '확인하다가 문제가 생겼어요')
  assert.doesNotMatch(JSON.stringify(broken), /hunter2|boom/)
  assert.equal(handles(), before)
})

test('진행기: 포트가 거부되면 뒤는 건너뛴다. -로 시작하는 사용자는 찾지도 않는다', async () => {
  const refused = await startCheck({ draft: { ...draft, port: await closedPort() }, steps: network(), timeoutSec: 5 }).done
  assert.equal(states(refused), 'ok failed skipped skipped skipped')
  assert.match(refused.steps[1]!.detail!, /거부했어요/)
  const user = await startCheck({ draft: { ...draft, user: '-oX' }, steps: network(), timeoutSec: 5 }).done
  assert.equal(states(user), 'failed skipped skipped skipped skipped')
})

test('진행기: 물어서 받은 답은 단계가 끝난 뒤 context에 남지 않는다', async () => {
  let kept: { answer?: unknown } | undefined
  let given: unknown
  const ok: Step = async () => ({ state: 'ok', detail: '' })
  const run = startCheck({
    draft,
    timeoutSec: 5,
    steps: {
      dns: ok,
      port: ok,
      'host-key': ok,
      // 연결이 남기는 함수처럼 context를 붙든다
      auth: async (context): ReturnType<Step> => {
        if (!context.answer) return { state: 'needs-secret', detail: '', secret: 'password', wrong: '' }
        kept = context
        given = context.answer.value
        return { state: 'ok', detail: '' }
      },
      facts: ok
    }
  })
  await run.done
  await run.answer('typed', false)
  assert.equal(given, 'typed')
  assert.equal(kept!.answer, undefined)
})

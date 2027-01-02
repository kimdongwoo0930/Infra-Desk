// 새 이미지로 바뀌었는지: 컨테이너와 이미지의 번호로만 견준다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPulls } from '../../src/main/containers/pulls'
import { changesOf } from '../../src/main/containers/redeploys'
import { fullImageName } from '../../src/shared/rules/imageRef'
import type { PullRun } from '../../src/shared/models/containers'

const stack = (all: Record<string, [string, string, boolean?][]>) => new Map(Object.entries(all).map(([service, list]) => [service, new Map(list.map(([id, image, running = true]) => [id, { image, running }]))]))

test('다시 만든 것, 새로 만든 것, 시작한 것, 그대로인 것', () => {
  const before = stack({ web: [['a', 'i1']], db: [['b', 'i2']], job: [['c', 'i3', false]], many: [['d', 'i4']] })
  const after = stack({ web: [['a2', 'i9']], db: [['b', 'i2']], job: [['c', 'i3']], many: [['d', 'i4'], ['e', 'i4']], cache: [['f', 'i5']] })
  assert.deepEqual(changesOf(before, after), { remade: ['web'], created: ['cache', 'many'], started: ['job'] })
  assert.deepEqual(changesOf(before, before), { remade: [], created: [], started: [] })
})

test('태그를 적지 않은 이름은 latest', () => {
  assert.equal(fullImageName('redis'), 'redis:latest')
  assert.equal(fullImageName('docker.io/library/redis:7'), 'redis:7')
  assert.equal(fullImageName('localhost:5000/app'), 'localhost:5000/app:latest')
})

for (const [label, before, after, same] of [
  ['이미 최신', 'one', 'one', true],
  ['새 이미지', 'one', 'two', false],
  ['처음 받음', undefined, 'two', false]
] as const)
  test(`[새로 받기]: ${label}`, async () => {
    let now: string | undefined = before
    let end!: (value: { code: number }) => void
    const reader = {
      images: async () => ({ images: now ? [{ id: now, names: ['redis:7'] }] : [] }),
      pull: async () => ({ state: 'started', done: new Promise((resolve) => (end = resolve)), place: () => undefined })
    }
    const runs: PullRun[] = []
    const pulls = createPulls({ watch: () => ({ compose: () => reader, serverKey: () => 'one' }) as never, changed: (_, run) => void runs.push(run) })
    await pulls.start('a', 'redis:7')
    now = after
    end({ code: 0 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual([runs.at(-1)!.status, runs.at(-1)!.same], ['done', same])
  })

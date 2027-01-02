// 판에서 옮긴 자리의 파일
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ContainersWatch } from '../../src/main/containers/watch'
import { createContainerViews } from '../../src/main/ipc/containerHandlers'
import { boardPlacesOf, createBoardPlaces } from '../../src/main/store/boardPlaces'
import type { Problem } from '../../src/shared/models/app'

const dir = (): string => mkdtempSync(join(tmpdir(), 'idr-board-'))
const none = { areas: {}, cards: {} }

test('서버마다 적고, 서버의 주소가 바뀌었으면 주지 않고, 지운 서버의 것은 지운다', async () => {
  const path = join(dir(), 'board-places.json')
  const store = createBoardPlaces({ path, max: 10, report: () => assert.fail() })
  await store.save('a', 'one', { areas: { alone: [0, 0] }, cards: { nweb: [12, 32] } })
  await store.save('b', 'two', { areas: { alone: [20, 0] }, cards: {} })
  const again = createBoardPlaces({ path, max: 10, report: () => assert.fail() })
  assert.deepEqual(again.load('a', 'one'), { areas: { alone: [0, 0] }, cards: { nweb: [12, 32] } })
  assert.deepEqual(again.load('a', 'moved'), none)
  await again.forget('a')
  assert.deepEqual(again.load('a', 'one'), none)
  await again.save('b', 'two', null)
  assert.deepEqual(again.load('b', 'two'), none)
})

test('지금 없는 것의 자리는 남기고, 넘으면 본 지 오래된 것부터 버린다', async () => {
  let time = 0
  const store = createBoardPlaces({ path: join(dir(), 'board-places.json'), max: 3, report: () => {}, now: () => ++time })
  await store.save('a', 's', { areas: {}, cards: { old: [1, 1] } })
  await store.save('a', 's', { areas: {}, cards: { two: [2, 2], three: [3, 3] } })
  assert.deepEqual(Object.keys(store.load('a', 's').cards).sort(), ['old', 'three', 'two'])
  await store.save('a', 's', { areas: {}, cards: { four: [4, 4] } })
  assert.deepEqual(Object.keys(store.load('a', 's').cards).sort(), ['four', 'three', 'two'])
})

test('화면에서 온 것은 모양과 크기를 본다', () => {
  assert.deepEqual(boardPlacesOf({ areas: {}, cards: { a: [1, 2] } }, 5), { areas: {}, cards: { a: [1, 2] } })
  for (const bad of [null, [], { areas: {} }, { areas: {}, cards: { a: [1] } }, { areas: {}, cards: { a: [1.5, 0] } }, { areas: {}, cards: { a: [1e9, 0] } }, { areas: {}, cards: { a: ['1', 0] } }, { areas: {}, cards: { ['k'.repeat(1001)]: [0, 0] } }]) assert.equal(boardPlacesOf(bad, 5), undefined)
  assert.equal(boardPlacesOf({ areas: {}, cards: { a: [0, 0], b: [0, 0] } }, 1), undefined)
})

test('읽지 못하는 파일은 옮겨 두고 알린다', () => {
  const folder = dir()
  writeFileSync(join(folder, 'board-places.json'), '{')
  const told: Problem[] = []
  const store = createBoardPlaces({ path: join(folder, 'board-places.json'), max: 3, report: (problem) => told.push(problem) })
  assert.deepEqual(store.load('a', 's'), none)
  assert.equal(told.length, 1)
  assert.ok(readdirSync(folder).some((name) => name.startsWith('board-places.json.broken-')))
})

test('화면의 길: 아는 서버만, 지금의 서버 것만, 이상한 것은 적지 않는다', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  let key = 'one'
  const store = createBoardPlaces({ path: join(dir(), 'board-places.json'), max: 600, report: () => {} })
  const views = createContainerViews({ containers: () => ({ serverKey: () => key }) as unknown as ContainersWatch, servers: () => [id], visible: () => true, send: () => {}, places: () => store })
  await views.saveBoardPlaces(id, { areas: {}, cards: { a: [1, 2] } })
  await views.saveBoardPlaces(id, { areas: {}, cards: { a: 'x' } })
  await views.saveBoardPlaces(id, undefined)
  await views.saveBoardPlaces('22222222-2222-4222-8222-222222222222', { areas: {}, cards: { b: [1, 2] } })
  assert.deepEqual(views.boardPlaces(id), { areas: {}, cards: { a: [1, 2] } })
  assert.deepEqual(store.load('22222222-2222-4222-8222-222222222222', 'one'), none)
  key = 'two'
  assert.deepEqual(views.boardPlaces(id), none)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { batchFailure } from '../../src/renderer/src/features/add-server/batchFailure'
import { importRows, selectionAfter } from '../../src/renderer/src/features/add-server/importRows'
import type { CheckStep, ImportHost } from '../../src/shared/models'

const step = (more: Partial<CheckStep>): CheckStep => ({ id: 'auth', state: 'failed', ...more })

test('실패한 줄은 main의 까닭과 할 일을 버리지 않고, config를 고치면 풀릴 것만 다시 읽으라고 한다', () => {
  const failed = step({ hints: ['사용자 이름'], todo: ['할 일'], command: 'chmod' })
  assert.deepEqual(batchFailure(failed), { savable: true, editable: true, wrongPassword: false, hints: ['사용자 이름'], todo: ['할 일'], command: 'chmod' })
  assert.equal(batchFailure(step({ id: 'port' })).editable, true)
  for (const reason of ['agent-refused', 'agent-silent', 'keychain-silent'] as const) assert.equal(batchFailure(step({ reason })).editable, false)
  assert.equal(batchFailure(step({ id: 'host-key', blocked: 'changed-app' })).savable, false)
})

test('키 파일이 없으면 [그래도 저장]이 없다', () => {
  assert.equal(batchFailure(step({ reason: 'key-missing' })).savable, false)
})

test('빈 목록을 읽은 것은 고른 것이 아니다. 고른 적이 있을 때만 남긴다', () => {
  const host = (alias: string, more: Partial<ImportHost> = {}): ImportHost => ({
    alias,
    host: `${alias}.example`,
    port: 22,
    user: 'me',
    auth: { kind: 'agent' },
    keyMissing: false,
    ...more
  })
  const rows = importRows([host('a'), host('b'), host('c', { keyMissing: true })], [])
  assert.deepEqual(selectionAfter(importRows([], []), null), [])
  assert.deepEqual(selectionAfter(rows, null), ['a', 'b'])
  assert.deepEqual(selectionAfter(rows, ['c', 'gone']), ['c'])
  assert.deepEqual(selectionAfter(rows, []), [])
})

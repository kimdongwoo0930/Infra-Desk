// "24시간 전보다"는 접속하는 곳이 바뀌기 앞의 값과 견주지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changed } from '../../src/renderer/src/features/monitoring/changed'

const data = (moved?: number) =>
  ({ range: '24h', buckets: [{ at: 1000, values: { disk: [40, 40] } }, { at: 2000, values: { disk: [43, 43] } }], ...(moved !== undefined && { moved }) }) as unknown as Parameters<typeof changed>[0]

test('표시를 넘어가지 않는다', () => {
  assert.equal(changed(data()), '24시간 전보다 +3%p')
  assert.equal(changed(data(500)), '24시간 전보다 +3%p')
  assert.equal(changed(data(1000)), undefined)
  assert.equal(changed(data(1500)), undefined)
})

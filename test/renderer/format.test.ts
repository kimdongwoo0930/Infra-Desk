// 크기를 적는 방식
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { size, usedOfTotal } from '../../src/renderer/src/lib/format'

const MB = 1024 ** 2
const GB = 1024 ** 3

test('1 GB가 안 되면 MB, 0일 때만 0 MB', () => {
  assert.deepEqual([size(0), size(1), size(6 * MB), size(105 * MB), size(GB), size(44.1 * GB)], ['0 MB', '1 MB', '6 MB', '105 MB', '1 GB', '44.1 GB'])
})

test('쓴 양과 전체: 단위가 같을 때만 앞의 것을 뺀다', () => {
  assert.equal(usedOfTotal(13.1 * GB, 44.1 * GB), '13.1 / 44.1 GB')
  assert.equal(usedOfTotal(6 * MB, 105 * MB), '6 / 105 MB')
  assert.equal(usedOfTotal(300 * MB, 44.1 * GB), '300 MB / 44.1 GB')
  assert.equal(usedOfTotal(0, 44.1 * GB), '0 MB / 44.1 GB')
})

// 가져오기 목록의 이름표는 짧게, 까닭은 말풍선에
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blockedLabel, ownerNote } from '../../src/renderer/src/features/add-server/blockedLabel'

test('이름표는 "등록 불가능"·"config 오류"이고 까닭은 말풍선. Git 전용과 이 기기는 말풍선이 없다', () => {
  const of = (reason: string) => blockedLabel({ reason, message: '까닭' })
  for (const reason of ['jump', 'windows', 'mobile']) assert.deepEqual(of(reason), { label: '등록 불가능', tip: '까닭' })
  assert.deepEqual(of('invalid'), { label: 'config 오류', tip: '까닭' })
  for (const reason of ['not-a-server', 'this-device']) assert.deepEqual(of(reason), { label: '까닭' })
})

test('남이 나눠 준 기기에만 이름표를 붙인다', () => {
  assert.deepEqual(ownerNote('shared'), { label: '공유받은 기기', tip: '다른 tailnet에서 나눠 준 기기예요' })
  assert.deepEqual([ownerNote('mine'), ownerNote('unknown')], [null, null])
})

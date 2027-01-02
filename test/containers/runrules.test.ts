// [다시 켜기] 화면의 글과 여러 줄 붙여넣기
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { envLines, madeAgo, mergeEnv, missingText, usedByText } from '../../src/renderer/src/features/containers/rules'

test('여러 줄 붙여넣기: 값은 = 뒤를 그대로, 빈 줄과 #은 건너뛰고, 같은 이름은 값을 바꾼다', () => {
  const got = envLines('# 주석\r\nA= x=y # z \r\n\nB="q"\n그냥 글\n=값')
  assert.deepEqual(got, { env: [{ name: 'A', value: ' x=y # z ' }, { name: 'B', value: '"q"' }], bad: [5, 6] })
  assert.deepEqual(mergeEnv([{ name: 'A', value: '' }, { name: '', value: '' }], got.env), got.env)
})

test('이미지 줄과 안내 줄의 글', () => {
  const day = 24 * 60 * 60 * 1000
  assert.deepEqual([0, 3, 22, 70, 400].map((days) => madeAgo(0, days * day)), ['오늘 만듦', '3일 전에 만듦', '3주 전에 만듦', '2개월 전에 만듦', '1년 전에 만듦'])
  assert.deepEqual([usedByText([]), usedByText(['a']), usedByText(['a', 'b', 'c'])], ['쓰는 컨테이너 없음', 'a', 'a 외 2개'])
  assert.equal(missingText(['privileged', 'memory', 'constructor']), '--privileged, 메모리 제한, --constructor')
})

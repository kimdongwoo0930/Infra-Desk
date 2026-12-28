// 전송 줄의 수와 글, 같은 이름의 답
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applied, bySetting, reached, restOf } from '../../src/renderer/src/features/transfer/answers'
import { detailText, durationText, percentOf, sampled, skippedText, speedOf, summaryText, type Sample } from '../../src/renderer/src/features/transfer/format'
import type { SameName, Transfer } from '../../src/shared/models/transfer'

const line = (more: Partial<Transfer> = {}): Transfer => ({ id: 1, serverId: 's', direction: 'download', name: 'a', isFolder: false, files: 1, filesDone: 0, bytes: 1000, bytesDone: 0, state: 'running', ...more })

test('받는 동안 커진 파일도 100%를 넘지 않는다', () => {
  assert.equal(percentOf(line({ bytesDone: 2500 })), 100)
  assert.equal(percentOf(line({ bytes: 0, bytesDone: 0, files: 4, filesDone: 1 })), 25)
  assert.equal(percentOf(line({ state: 'done' })), 100)
})

test('속도는 처음 1초는 보이지 않고, 최근 몇 초의 평균이다', () => {
  let samples: Sample[] = []
  for (let at = 0; at <= 10_000; at += 500) {
    samples = sampled(samples, { at, bytes: at < 5000 ? 0 : (at - 5000) * 2 })
    if (at === 500) assert.equal(speedOf(samples, 0), undefined)
  }
  // 앞의 멈춰 있던 5초는 빠진다
  assert.equal(speedOf(samples, 0), 2000)
  assert.equal(durationText(0.2), '1초')
  assert.equal(durationText(61), '2분')
  assert.equal(durationText(3900), '1시간 5분')
})

test('줄의 글', () => {
  assert.equal(detailText(line({ isFolder: true, files: 340, filesDone: 12, bytesDone: 500 }), 100), '파일 12 / 340 · 100 B/s · 5초 남음')
  assert.equal(detailText(line({ state: 'cancelled', isFolder: true, filesDone: 12 }), undefined), '취소함 · 파일 12개는 받았어요')
  assert.equal(detailText(line({ state: 'done', bytesDone: 10, skipped: { links: 3, special: 0, badName: 0, denied: 0 } }), undefined), '10 B · 끝 · 링크 3개는 건너뛰었어요')
  assert.equal(detailText(line({ direction: 'upload', state: 'cancelled', isFolder: true, filesDone: 12 }), undefined), '취소함 · 파일 12개는 올렸어요')
  assert.equal(detailText(line({ direction: 'upload', finishing: true }), 100), '서버에서 덮어쓰는 중')
  assert.equal(detailText(line({ direction: 'upload' }), undefined), '올리는 중')
  assert.equal(skippedText({ links: 0, special: 0, badName: 0, denied: 0 }), undefined)
  assert.equal(summaryText([line(), line({ state: 'stopped' }), line({ state: 'done' })]), '1개 진행 중 · 1개 멈춤')
})

const one = (key: number, more: Partial<SameName> = {}): SameName => ({ key, path: 'x', name: 'x', incoming: 'file', existing: 'file', canMerge: false, canOverwrite: true, suggested: 'x (1)', there: { size: 1, modifiedAt: 1 }, coming: { size: 1, modifiedAt: 1 }, ...more })
const folder = one(0, { incoming: 'dir', existing: 'dir', canMerge: true, canOverwrite: false })

test('설정의 덮어쓰기는 폴더에는 합치기, 할 수 없으면 묻는다', () => {
  assert.deepEqual(bySetting(one(1), 'overwrite'), { key: 1, do: 'overwrite' })
  assert.deepEqual(bySetting(folder, 'overwrite'), { key: 0, do: 'merge' })
  assert.equal(bySetting(one(1, { incoming: 'dir', canOverwrite: false }), 'overwrite'), undefined)
  assert.deepEqual(bySetting(one(1), 'rename'), { key: 1, do: 'rename', name: 'x (1)' })
  assert.equal(bySetting(one(1), 'ask'), undefined)
})

test('모두에 적용은 할 수 있는 것에만 하고, 덮어쓰기와 합치기를 섞지 않는다', () => {
  assert.equal(applied(folder, 'overwrite'), undefined)
  assert.equal(applied(one(1), 'merge'), undefined)
  assert.deepEqual(applied(folder, 'skip'), { key: 0, do: 'skip' })
})

test('합치지 않기로 한 폴더 안의 것은 묻지 않고 수에서도 뺀다', () => {
  const same = [folder, one(1, { within: 0 }), one(2, { within: 0 }), one(3)]
  assert.equal(restOf(same, 0, new Map(), 'merge'), 0)
  assert.equal(restOf(same, 0, new Map(), 'skip'), 1)
  assert.equal(restOf(same, 0, new Map(), 'rename'), 1)
  assert.equal(reached(same[1]!, same, new Map([[0, { key: 0, do: 'skip' }]])), false)
})

test('남은 것의 수는 고른 답을 정말로 적용할 수 있는 것만', () => {
  const inside = [folder, ...[1, 2, 3, 4, 5, 6, 7].map((key) => one(key, { within: 0 }))]
  assert.equal(restOf(inside, 0, new Map(), 'merge'), 0)
  assert.equal(restOf([folder, one(1, { incoming: 'dir', existing: 'dir', canMerge: true, canOverwrite: false })], 0, new Map(), 'merge'), 1)
  const mixed = [one(0), one(1), one(2), one(3, { incoming: 'dir', existing: 'dir', canMerge: true, canOverwrite: false })]
  assert.equal(restOf(mixed, 0, new Map(), 'overwrite'), 2)
  assert.equal(restOf(mixed, 0, new Map(), 'skip'), 3)
})

test('멈춘 줄에도 건너뛴 것을 적는다', () => {
  assert.equal(detailText(line({ state: 'stopped', message: '파일 1개를 받지 못했어요', skipped: { links: 0, special: 0, badName: 0, denied: 1 } }), undefined), '파일 1개를 받지 못했어요 · 권한 없는 폴더 1개는 건너뛰었어요')
})

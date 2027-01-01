// 아직 없는 기능의 설정은 분류 단위로 꺼진다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOff, offNote } from '../../src/renderer/src/features/settings/off'
import { ALL_FEATURES, REAL_FEATURES } from '../../src/shared/config/features'

const inSection = (...sections: string[]) => sections.map((section) => ({ section }))
const confirms = (['terminal', 'files', 'containers', 'containers'] as const).map((needs) => ({ section: 'confirm', needs }))

test('기능이 없는 분류는 꺼지고 한 줄로 까닭을 말한다', () => {
  assert.ok(!isOff({ section: 'containers' }, REAL_FEATURES))
  assert.ok(isOff({ section: 'containers' }, { ...REAL_FEATURES, containers: false }))
  assert.ok(!isOff({ section: 'monitoring' }, REAL_FEATURES))
  // 파일 분류는 편집기와 다운로드까지 켜졌다
  assert.ok(!isOff({ section: 'files' }, REAL_FEATURES))
  assert.equal(offNote([{ section: 'confirm', needs: 'editorSave' }], { ...REAL_FEATURES, editorSave: false }), '아직 할 수 없어요. 에디터의 저장이 생기면 쓸 수 있어요')
  assert.equal(offNote([{ section: 'confirm', needs: 'editorSave' }], REAL_FEATURES), undefined)
  assert.equal(offNote([{ section: 'files', needs: 'editor' }], REAL_FEATURES), undefined)
  assert.equal(offNote([{ section: 'files', needs: 'transfer' }], { ...REAL_FEATURES, transfer: false }), '아직 할 수 없어요. 업로드·다운로드가 생기면 쓸 수 있어요')
  // 터미널 분류와 tmux, 설치 권하기까지 풀렸다
  assert.ok(!isOff({ section: 'terminal' }, REAL_FEATURES))
  assert.equal(offNote([{ section: 'terminal', needs: 'tmuxInstall' }], REAL_FEATURES), undefined)
  assert.equal(offNote(inSection('monitoring'), { ...REAL_FEATURES, metrics: false }), '아직 할 수 없어요. 모니터링이 생기면 쓸 수 있어요')
  assert.equal(offNote(confirms.slice(2), { ...REAL_FEATURES, containers: false }), '아직 할 수 없어요. 컨테이너가 생기면 쓸 수 있어요')
  assert.ok(!isOff(confirms[0]!, REAL_FEATURES))
})

test('기능을 켜면 저절로 풀리고, 다른 분류는 처음부터 쓸 수 있다', () => {
  for (const item of [...inSection('terminal', 'files', 'monitoring', 'containers'), ...confirms]) assert.ok(!isOff(item, ALL_FEATURES))
  assert.equal(offNote(inSection('general'), REAL_FEATURES), undefined)
  assert.equal(offNote(inSection('terminal'), ALL_FEATURES), undefined)
})

// 파일 탭 적기와 되살리기: 화면이 보낸 것과 screen.json에 있던 것을 같은 규칙으로 거른다
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createScreenData, parseLayout } from '../../src/main/store/screenData'
import { fileTabsMax } from '../../src/shared/config/limits'
import { fileTabId, fileTabPath } from '../../src/shared/rules/fileTab'
import { tempDir } from '../helpers/temp'

test('파일 탭의 id는 정리한 절대 경로만 받는다', () => {
  for (const path of ['/a', '/home/u/한글 이름.txt', '/a/..b', '/a:b']) assert.equal(fileTabPath(fileTabId(path)), path)
  for (const id of ['file:', 'file:/', 'file:a', 'file:~/a', 'file:/a/../b', 'file://a', 'file:/a/', 'file:/a\0b', `file:/${'a'.repeat(4096)}`, `file:/${'한'.repeat(1400)}`, 'edit', '/a']) {
    assert.equal(fileTabPath(id), undefined, id.slice(0, 30))
  }
})

test('screen.json의 이상한 파일 탭은 버리고, 수에 상한을 둔다', () => {
  const many = Array.from({ length: fileTabsMax + 5 }, (_, i) => `file:/f${i}`)
  const layout = parseLayout({
    view: 's',
    servers: {
      s: { tabs: ['terminal-1', 'file:/a', 'file:/a', 'file:../x', 'file:/a/../etc/shadow', 7, null, 'no-such-tab'], active: 'file:/a' },
      t: { tabs: [...many, 'terminal-1', 'edit'], active: many.at(-1) }
    }
  })!
  assert.deepEqual(layout.servers['s'], { tabs: ['terminal-1', 'file:/a'], active: 'file:/a' })
  assert.deepEqual(layout.servers['t'], { tabs: [...many.slice(0, fileTabsMax), 'terminal-1', 'edit'], active: 'overview' })
})

test('0.0.2의 screen.json을 그대로 읽고, 파일 탭은 경로만 적는다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'screen.json'), JSON.stringify({ version: 1, view: 's', servers: { s: { tabs: ['terminal-2', 'edit'], active: 'terminal-2' } } }))
  const store = createScreenData(dir, () => assert.fail('읽지 못했어요'))
  assert.deepEqual(store.get().servers['s'], { tabs: ['terminal-2', 'edit'], active: 'terminal-2' })
  store.save({ view: 's', servers: { s: { tabs: ['file:/srv/.env'], active: 'file:/srv/.env' } } })
  await store.idle()
  assert.deepEqual(createScreenData(dir, () => {}).get().servers['s'], { tabs: ['file:/srv/.env'], active: 'file:/srv/.env' })
})

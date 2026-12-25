// 메뉴, 창 버튼, 단축키 글, OS 흉내. 실제 Windows에서 돌린 것은 아니다
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { MenuItemConstructorOptions } from 'electron'
import { menuTemplate } from '../../src/main/app/menuTemplate'
import { titleBarOverlay, windowChrome } from '../../src/main/app/windowChrome'
import { platformOf, shownOs, usePlatform } from '../../src/main/system/platform'
import { accelerator, shortcutText } from '../../src/shared/config/shortcuts'
import type { Os } from '../../src/shared/config/os'

const items = (os: Os, developer = false): MenuItemConstructorOptions[] =>
  menuTemplate(os, { send: () => {}, developer }).flatMap((menu) => menu.submenu as MenuItemConstructorOptions[])

const keys = (os: Os): string[] => items(os).flatMap((i) => (i.accelerator ? [i.accelerator] : []))
const roles = (os: Os, developer = false): string[] => items(os, developer).flatMap((i) => (i.role ? [i.role] : []))

test('맥의 메뉴는 전과 같다', () => {
  assert.deepEqual(keys('mac'), ['CmdOrCtrl+,', 'CmdOrCtrl+B', 'Alt+CmdOrCtrl+B', 'CmdOrCtrl+T', 'CmdOrCtrl+E', 'CmdOrCtrl+W', 'Shift+CmdOrCtrl+W'])
  assert.deepEqual(roles('mac'), [
    'about', 'hide', 'hideOthers', 'unhide', 'quit',
    'undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll',
    'zoomIn', 'zoomOut', 'resetZoom', 'togglefullscreen',
    'minimize', 'zoom', 'close', 'front'
  ])
})

test('Windows 메뉴: 맥에만 있는 항목이 없고 Ctrl+=로도 확대한다', () => {
  assert.deepEqual(keys('windows'), ['CmdOrCtrl+,', 'CmdOrCtrl+B', 'Alt+CmdOrCtrl+B', 'CmdOrCtrl+=', 'CmdOrCtrl+T', 'CmdOrCtrl+E', 'CmdOrCtrl+W', 'Shift+CmdOrCtrl+W'])
  for (const role of ['hide', 'hideOthers', 'unhide', 'front', 'zoom']) assert.ok(!roles('windows').includes(role), role)
  for (const role of ['undo', 'cut', 'copy', 'paste', 'selectAll', 'zoomIn', 'zoomOut', 'resetZoom', 'togglefullscreen']) {
    assert.ok(roles('windows').includes(role), role)
  }
  assert.ok(roles('windows', true).includes('reload') && roles('windows', true).includes('toggleDevTools'))
  assert.ok(!roles('windows').includes('reload'))
  assert.deepEqual(menuTemplate('linux', { send: () => {}, developer: false }).map((m) => m.label), ['InfraDesk', '편집', '보기', '탭', '창'])
})

test('단축키 글', () => {
  assert.equal(shortcutText('toggleRight', 'mac'), '⌥⌘B')
  assert.equal(shortcutText('toggleRight', 'windows'), 'Ctrl+Alt+B')
  assert.equal(shortcutText('closeWindow', 'mac'), '⇧⌘W')
  assert.equal(shortcutText('closeWindow', 'linux'), 'Ctrl+Shift+W')
  assert.equal(shortcutText('fontBigger', 'mac'), '⌘+')
  assert.equal(shortcutText('fontBigger', 'windows'), 'Ctrl+=')
  assert.equal(shortcutText('fontSmaller', 'mac'), '⌘−')
  assert.equal(accelerator('toggleRight'), 'Alt+CmdOrCtrl+B')
})

test('창 버튼: 맥은 신호등, 다른 OS는 상단 바 색의 겹침', () => {
  assert.deepEqual(windowChrome('mac', 'dark'), { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 15 } })
  assert.deepEqual(windowChrome('windows', 'light'), { titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlay('light') })
})

test('창 버튼의 색과 높이는 토큰과 같다', () => {
  const css = readFileSync(new URL('../../src/renderer/src/styles/tokens.css', import.meta.url), 'utf8')
  const [dark, light] = css.split("[data-theme='light']")
  const token = (block: string, name: string): string => new RegExp(`--${name}: ([^;]+);`).exec(block)![1]!
  for (const [theme, block] of [['dark', dark!], ['light', light!]] as const) {
    const overlay = titleBarOverlay(theme)
    assert.equal(overlay.color, token(block, 'id-surface'))
    assert.equal(overlay.symbolColor, token(block, 'id-ink'))
    assert.equal(overlay.height, parseInt(token(css, 'spacing-header-height'), 10) - 1)
  }
})

test('INFRADESK_OS=windows는 개발 때만 보이는 OS를 바꾸고 파일 규칙은 그대로다', () => {
  const back = usePlatform('darwin')
  try {
    assert.equal(shownOs(false, { INFRADESK_OS: 'windows' }), 'windows')
    assert.equal(shownOs(true, { INFRADESK_OS: 'windows' }), 'mac')
    assert.equal(shownOs(false, {}), 'mac')
    assert.equal(platformOf('darwin').os, 'mac')
  } finally {
    back()
  }
})

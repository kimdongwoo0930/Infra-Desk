// 메뉴, 창 버튼, 단축키 글, OS 흉내. 실제 Windows에서 돌린 것은 아니다
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { MenuItemConstructorOptions } from 'electron'
import { menuTemplate } from '../../src/main/app/menuTemplate'
import { titleBarOverlay, watchFullScreen, windowChrome } from '../../src/main/app/windowChrome'
import { platformOf, shownOs, usePlatform } from '../../src/main/system/platform'
import { fullScreenFeed } from '../../src/preload/fullScreen'
import { IPC } from '../../src/shared/bridge/bridge'
import { accelerator, shortcutText } from '../../src/shared/config/shortcuts'
import type { Os } from '../../src/shared/config/os'

const items = (os: Os, developer = false): MenuItemConstructorOptions[] =>
  menuTemplate(os, { send: () => {}, developer, terminal: false }).flatMap((menu) => menu.submenu as MenuItemConstructorOptions[])

const keys = (os: Os): string[] => items(os).flatMap((i) => (i.accelerator ? [i.accelerator] : []))
const roles = (os: Os, developer = false): string[] => items(os, developer).flatMap((i) => (i.role ? [i.role] : []))

/** 터미널 글자 크기와 화면 확대가 같이 쓰는 키 */
const ZOOM = ['CmdOrCtrl+Plus', 'CmdOrCtrl+-', 'CmdOrCtrl+0', 'CmdOrCtrl+=', 'CmdOrCtrl+numadd', 'CmdOrCtrl+numsub', 'CmdOrCtrl+num0']

test('맥의 메뉴는 전과 같다', () => {
  assert.deepEqual(keys('mac'), ['CmdOrCtrl+,', 'CmdOrCtrl+B', 'Alt+CmdOrCtrl+B', ...ZOOM, 'CmdOrCtrl+T', 'CmdOrCtrl+E', 'CmdOrCtrl+S', 'CmdOrCtrl+W', 'Shift+CmdOrCtrl+W'])
  assert.deepEqual(roles('mac'), [
    'about', 'hide', 'hideOthers', 'unhide', 'quit',
    'undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll',
    'togglefullscreen',
    'minimize', 'zoom', 'close', 'front'
  ])
})

test('Windows 메뉴: 맥에만 있는 항목이 없고 확대는 화면이 가르는 명령이다', () => {
  // 보이는 것은 Shift를 더한 조합, Shift 없는 것은 터미널 밖에서 도는 숨은 항목
  assert.deepEqual(keys('windows'), [
    'CmdOrCtrl+,', 'Shift+CmdOrCtrl+B', 'CmdOrCtrl+B', 'Alt+CmdOrCtrl+B', ...ZOOM,
    'Shift+CmdOrCtrl+T', 'Shift+CmdOrCtrl+E', 'CmdOrCtrl+S', 'Shift+CmdOrCtrl+W', 'CmdOrCtrl+T', 'CmdOrCtrl+E', 'CmdOrCtrl+W', 'Alt+F4'
  ])
  const hidden = items('windows').filter((i) => i.visible === false).map((i) => i.accelerator)
  for (const plain of ['CmdOrCtrl+B', 'CmdOrCtrl+T', 'CmdOrCtrl+E', 'CmdOrCtrl+W']) assert.ok(hidden.includes(plain), plain)
  for (const role of ['hide', 'hideOthers', 'unhide', 'front', 'zoom']) assert.ok(!roles('windows').includes(role), role)
  for (const role of ['undo', 'cut', 'copy', 'paste', 'selectAll', 'togglefullscreen']) {
    assert.ok(roles('windows').includes(role), role)
  }
  assert.ok(roles('windows', true).includes('reload') && roles('windows', true).includes('toggleDevTools'))
  assert.ok(!roles('windows').includes('reload'))
  assert.deepEqual(menuTemplate('linux', { send: () => {}, developer: false, terminal: false }).map((m) => m.label), ['InfraDesk', '편집', '보기', '탭', '창'])
})

test('확대 키는 role이 아니라 화면에 보낸다. 터미널 글자와 화면이 같이 바뀌지 않게', () => {
  const sent: string[] = []
  for (const os of ['mac', 'windows'] as const) {
    const all = menuTemplate(os, { send: (command) => void sent.push(command), developer: false, terminal: true }).flatMap((menu) => menu.submenu as MenuItemConstructorOptions[])
    for (const item of all.filter((i) => ZOOM.includes(String(i.accelerator)))) (item.click as () => void)()
    assert.deepEqual(sent.splice(0), ['zoom-in', 'zoom-out', 'zoom-reset', 'zoom-in', 'zoom-in', 'zoom-out', 'zoom-reset'])
    assert.ok(!all.some((i) => /zoomIn|zoomOut|resetZoom/.test(i.role ?? '')))
  }
})

test('단축키 글', () => {
  assert.equal(shortcutText('toggleRight', 'mac'), '⌥⌘B')
  assert.equal(shortcutText('toggleRight', 'windows'), 'Ctrl+Alt+B')
  assert.equal(shortcutText('closeWindow', 'mac'), '⇧⌘W')
  assert.equal(shortcutText('closeWindow', 'linux'), 'Alt+F4')
  assert.equal(shortcutText('closeTab', 'windows'), 'Ctrl+Shift+W')
  assert.equal(shortcutText('newTerminal', 'windows'), 'Ctrl+Shift+T')
  assert.equal(shortcutText('newTerminal', 'mac'), '⌘T')
  assert.equal(shortcutText('copy', 'windows'), 'Ctrl+Shift+C')
  assert.equal(shortcutText('paste', 'windows'), 'Ctrl+V')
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

test('전체 화면: main은 들어가고 나올 때 참·거짓 하나를 보낸다', () => {
  const listeners = new Map<string, () => void>()
  const told: boolean[] = []
  watchFullScreen({ on: (event: string, cb: () => void) => listeners.set(event, cb) } as never, (value) => told.push(value))
  assert.deepEqual([...listeners.keys()], ['enter-full-screen', 'leave-full-screen'])
  listeners.get('enter-full-screen')!()
  listeners.get('leave-full-screen')!()
  assert.deepEqual(told, [true, false])
})

test('전체 화면: 화면은 지금 값을 바로 한 번 받는다. 듣기 전에 바뀐 것도 놓치지 않는다', () => {
  const feed = fullScreenFeed(undefined)
  feed.set(true)
  const got: boolean[] = []
  const stop = feed.on((value) => got.push(value))
  feed.set(false)
  // 참이 아닌 것은 거짓
  feed.set('true')
  stop()
  feed.set(true)
  assert.deepEqual(got, [true, false, false])
  // 새로 고친 화면
  const again: boolean[] = []
  fullScreenFeed(true).on((value) => again.push(value))
  assert.deepEqual(again, [true])
})

test('전체 화면: 채널은 정해 둔 하나이고 preload는 듣기만 연다', () => {
  assert.equal(IPC.fullScreen, 'window:full-screen')
  const preload = readFileSync(new URL('../../src/preload/index.ts', import.meta.url), 'utf8')
  assert.match(preload, /ipcRenderer\.on\(IPC\.fullScreen,/)
  assert.doesNotMatch(preload, /ipcRenderer\.(send|sendSync|invoke)\(IPC\.fullScreen/)
  const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8')
  assert.match(main, /watchFullScreen\(window, \(fullScreen\) => sendTo\(window\.webContents, IPC\.fullScreen, fullScreen\)\)/)
})

test('터미널이 없으면 메뉴의 [새 터미널]은 꺼져 있다', () => {
  for (const terminal of [false, true]) {
    const all = menuTemplate('mac', { send: () => {}, developer: false, terminal }).flatMap((menu) => menu.submenu as MenuItemConstructorOptions[])
    assert.equal(all.find((i) => i.label === '새 터미널')!.enabled, terminal)
  }
})

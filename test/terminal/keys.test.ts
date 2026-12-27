// Windows에서 터미널이 가로채는 키. 실제 Windows에서 돌린 것은 아니다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { terminalKey, type PressedKey } from '../../src/renderer/src/features/terminal/keys'

const press = (code: string, extra: Partial<PressedKey> = {}): PressedKey => ({ code, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...extra })

test('Ctrl+C는 고른 글이 있으면 복사, 없으면 셸의 ^C', () => {
  assert.equal(terminalKey(press('KeyC'), true), 'copy-and-unselect')
  assert.equal(terminalKey(press('KeyC'), false), undefined)
})

test('Ctrl+V와 Ctrl+Shift+V는 붙여넣기, Ctrl+Shift+C는 복사', () => {
  assert.equal(terminalKey(press('KeyV'), false), 'paste')
  assert.equal(terminalKey(press('KeyV', { shiftKey: true }), false), 'paste')
  assert.equal(terminalKey(press('KeyC', { shiftKey: true }), false), 'copy')
})

test('나머지는 셸로. AltGr(Ctrl+Alt)도', () => {
  for (const code of ['KeyW', 'KeyE', 'KeyT', 'KeyB', 'KeyK']) assert.equal(terminalKey(press(code), true), undefined, code)
  assert.equal(terminalKey(press('KeyV', { altKey: true }), false), undefined)
  assert.equal(terminalKey(press('KeyC', { ctrlKey: false }), true), undefined)
})

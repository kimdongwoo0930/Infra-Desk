// 붙여넣기는 진짜로 누른 직후에, 포커스가 있는 창에서만
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPasteGate } from '../../src/main/app/pasteGate'

test('누른 것이 없으면 받지 않고, 누른 직후에 한 번만 받는다', () => {
  let time = 0
  const gate = createPasteGate(() => time, 2000)
  assert.equal(gate.take(true), false)
  for (const type of ['mouseMove', 'mouseWheel', 'keyUp', 'char']) gate.saw(type)
  assert.equal(gate.take(true), false)
  for (const type of ['rawKeyDown', 'keyDown', 'mouseDown', 'mouseUp']) {
    gate.saw(type)
    time += 2000
    assert.equal(gate.take(true), true, type)
    assert.equal(gate.take(true), false, type)
  }
  gate.saw('mouseDown')
  time += 2001
  assert.equal(gate.take(true), false)
})

test('창에 포커스가 없으면 받지 않는다', () => {
  const gate = createPasteGate(() => 0)
  gate.saw('mouseDown')
  assert.equal(gate.take(false), false)
})

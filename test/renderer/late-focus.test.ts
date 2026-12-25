// 타이머로 늦게 주는 포커스: 사용자가 이미 칸으로 옮겨 갔으면 가져오지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { focusUnlessEntering } from '../../src/renderer/src/lib/lateFocus'

/** 선택자 목록 가운데 kinds에 든 것이 있으면 맞는 가짜 요소. `:not(…)`은 앞부분만 본다 */
const element = (kind: string, inside: string | null) => {
  const hit = (selector: string, kinds: (string | null)[]): boolean => selector.split(', ').some((part) => kinds.includes(part.split(':')[0]!))
  return { matches: (s: string) => hit(s, [kind]), closest: (s: string) => (hit(s, [inside]) ? {} : null) }
}

const moved = (active: ReturnType<typeof element> | null): boolean => {
  let focused = false
  focusUnlessEntering({ focus: () => (focused = true) }, active)
  return focused
}

test('작업 영역이나 창의 칸에 있으면 그대로 둔다', () => {
  for (const kind of ['input', 'textarea', 'select', '[contenteditable]', '[role=combobox]', '[role=checkbox]', '[role=radio]', '[role=switch]']) {
    assert.equal(moved(element(kind, 'main')), false, kind)
  }
  assert.equal(moved(element('input', '[role=dialog]')), false)
})

test('메뉴·단추·탭이 돌려놓은 포커스나 아무 데도 없을 때는 첫 칸으로 간다', () => {
  assert.equal(moved(null), true)
  assert.equal(moved(element('body', null)), true)
  for (const kind of ['button', '[role=tab]', '[role=menuitem]']) assert.equal(moved(element(kind, 'main')), true, kind)
  // 왼쪽 목록의 것은 작업 영역의 칸이 아니다
  assert.equal(moved(element('input', null)), true)
})

test('옮길 곳이 없으면 아무것도 하지 않는다', () => {
  assert.doesNotThrow(() => focusUnlessEntering(null, null))
})

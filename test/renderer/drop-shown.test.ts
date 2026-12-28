import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paintedValue } from '../../src/renderer/src/features/transfer/painted'

function screen() {
  let queue: (() => void)[] = []
  const value = paintedValue<string>((run) => void queue.push(run))
  /** 프레임 하나 */
  const frame = (): void => {
    const now = queue
    queue = []
    for (const run of now) run()
  }
  return { value, frame }
}

test('놓기 바로 앞에 바뀐 표시는 아직 보인 것이 아니다', () => {
  const { value, frame } = screen()
  value.show('/a')
  frame()
  frame()
  value.show('/b')
  frame()
  assert.equal(value.get(), '/a')
  frame()
  assert.equal(value.get(), '/b')
})

test('프레임마다 바뀌어도 그려진 것을 따라온다', () => {
  const { value, frame } = screen()
  for (const path of ['/a', '/b', '/c', '/d']) {
    value.show(path)
    frame()
  }
  assert.equal(value.get(), '/c')
})

test('치운 뒤에는 앞의 끌기에서 그리던 것이 돌아오지 않는다', () => {
  const { value, frame } = screen()
  value.show('/a')
  value.clear()
  frame()
  frame()
  assert.equal(value.get(), null)
})

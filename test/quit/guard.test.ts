// 저장 안 한 파일이 있을 때 끄기·닫기를 막는 것과, 화면이 답하지 않을 때
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUnsavedGuard, type GuardedWindow } from '../../src/main/quit/guard'

const SILENT = 30
const later = (ms = SILENT * 3): Promise<void> => new Promise((done) => setTimeout(done, ms))

function setup(discard = false) {
  const seen = { asked: [] as string[], os: 0, closed: 0, quit: 0 }
  const guard = createUnsavedGuard(() => void seen.quit++, SILENT)
  const window: GuardedWindow = {
    id: 1,
    ask: (reason) => void seen.asked.push(reason),
    askOs: async () => (seen.os++, discard),
    close: () => void seen.closed++
  }
  return { guard, window, seen }
}

test('저장 안 한 것이 없으면 막지 않는다', () => {
  const { guard, window } = setup()
  assert.equal(guard.blocksClose(window), false)
  guard.report(1, [])
  assert.equal(guard.blocksQuit([window]), false)
})

test('화면이 받았다고 하면 OS 창을 띄우지 않고 답을 기다린다', async () => {
  const { guard, window, seen } = setup()
  guard.report(1, ['a'])
  assert.equal(guard.blocksQuit([window]), true)
  guard.answer(1, 'seen')
  await later()
  assert.deepEqual([seen.os, seen.quit], [0, 0])
  guard.answer(1, 'proceed')
  assert.equal(seen.quit, 1)
  // 버려도 된다고 한 창은 다시 막지 않는다
  assert.equal(guard.blocksQuit([window]), false)
  assert.equal(guard.blocksClose(window), false)
})

test('취소하면 그대로 두고 다음에 또 묻는다', () => {
  const { guard, window, seen } = setup()
  guard.report(1, ['a'])
  guard.blocksClose(window)
  guard.answer(1, 'seen')
  guard.answer(1, 'cancel')
  assert.equal(guard.blocksClose(window), true)
  assert.deepEqual(seen.asked, ['close', 'close'])
  guard.answer(1, 'proceed')
  assert.deepEqual([seen.closed, seen.quit], [1, 0])
})

test('화면이 답하지 않으면 OS 창으로 묻는다', async () => {
  for (const discard of [false, true]) {
    const { guard, window, seen } = setup(discard)
    guard.report(1, ['a'])
    guard.blocksQuit([window])
    await later()
    assert.deepEqual([seen.os, seen.quit], [1, discard ? 1 : 0])
  }
})

test('한 번 답한 뒤 화면이 멈춰도 다시 끄면 OS 창이 뜬다', async () => {
  const { guard, window, seen } = setup(true)
  guard.report(1, ['a'])
  guard.blocksQuit([window])
  guard.answer(1, 'seen')
  guard.blocksQuit([window])
  await later()
  assert.deepEqual([seen.os, seen.quit], [1, 1])
})

test('화면이 죽으면 막지 않고, 끄던 중이면 마저 끈다', async () => {
  const { guard, window, seen } = setup()
  guard.report(1, ['a'])
  guard.blocksQuit([window])
  guard.forget(1)
  assert.equal(seen.quit, 1)
  assert.equal(guard.blocksQuit([window]), false)
  await later()
  assert.equal(seen.os, 0)
})

test('OS 창에서 취소한 뒤 화면이 풀려서 고른 것은 듣는다', async () => {
  const { guard, window, seen } = setup(false)
  guard.report(1, ['a'])
  guard.blocksQuit([window])
  await later()
  guard.answer(1, 'seen')
  guard.answer(1, 'proceed')
  assert.equal(seen.quit, 1)
})

test('저장 안 한 것이 없어도 복사하는 중이면 묻고, 끄겠다고 하면 끈다', () => {
  const seen = { quit: 0, asked: 0 }
  const guard = createUnsavedGuard(() => void seen.quit++, 10_000, (reason) => reason === 'quit')
  const window: GuardedWindow = { id: 1, ask: () => void seen.asked++, askOs: async () => false, close: () => {} }
  assert.equal(guard.blocksClose(window), false)
  assert.equal(guard.blocksQuit([window]), true)
  guard.answer(1, 'proceed')
  assert.deepEqual([seen.asked, seen.quit], [1, 1])
  assert.equal(guard.blocksQuit([window]), false)
})

test('전송이 끝나면 끄기를 고르면 창을 그대로 두고 알려 주며, 다시 끄면 또 묻는다', async () => {
  let later_ = 0
  let quit = 0
  const asked: string[] = []
  const guard = createUnsavedGuard(() => void quit++, SILENT, () => true, () => void later_++)
  const window: GuardedWindow = { id: 1, ask: (reason) => void asked.push(reason), askOs: async () => false, close: () => {} }
  guard.blocksQuit([window])
  guard.answer(1, 'seen')
  guard.answer(1, 'later')
  await later()
  assert.deepEqual([later_, quit], [1, 0])
  assert.equal(guard.blocksQuit([window]), true)
  assert.equal(asked.length, 2)
  guard.answer(1, 'proceed')
  assert.equal(quit, 1)
})

test('끄기 직전에 저장 안 한 파일이 생겼으면 다시 묻는다', () => {
  const { guard, window, seen } = setup()
  guard.report(1, ['a'])
  assert.equal(guard.blocksQuit([window]), true)
  guard.answer(1, 'later')
  // 기다림이 끝나 다시 끈다
  assert.equal(guard.blocksQuit([window]), true)
  assert.deepEqual(seen.asked, ['quit', 'quit'])
})

test('로그아웃에서 [저장 안 하고 끄기]를 골라도 앱을 끈다', () => {
  const { guard, window, seen } = setup()
  guard.report(1, ['a'])
  assert.equal(guard.blocksQuit([window], 'logout'), true)
  guard.answer(1, 'proceed')
  assert.deepEqual([seen.asked, seen.quit, seen.closed], [['logout'], 1, 0])
})

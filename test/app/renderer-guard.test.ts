// 화면이 멈추거나 죽었을 때 묻고 다시 연다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { watchRenderer } from '../../src/main/app/rendererGuard'

function fake() {
  const done: string[] = []
  const asked: { message: string; buttons: string[]; signal: AbortSignal; answer(response: number): Promise<void> }[] = []
  let crashed = false
  const contents = Object.assign(new EventEmitter(), {
    isCrashed: () => crashed,
    forcefullyCrashRenderer() {
      done.push('crash')
      crashed = true
      contents.emit('render-process-gone', {}, { reason: 'killed' })
    },
    reload: () => void done.push('reload')
  })
  const window = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false, close: () => void done.push('close') })
  watchRenderer(window as never, (_window, options) => new Promise((resolve) => {
    asked.push({
      message: options.message,
      buttons: options.buttons!,
      signal: options.signal!,
      answer: async (response) => {
        resolve({ response, checkboxChecked: false })
        await new Promise((next) => setImmediate(next))
      }
    })
  }))
  return { window, contents, asked, done, die: (reason: string) => ((crashed = true), contents.emit('render-process-gone', {}, { reason })) }
}

test('멈춘 화면은 끝낸 뒤 다시 읽고, 우리가 끝낸 것은 또 묻지 않는다', async () => {
  const x = fake()
  x.window.emit('unresponsive')
  await x.asked[0].answer(0)
  await new Promise((next) => setImmediate(next))
  assert.deepEqual(x.done, ['crash', 'reload'])
  assert.equal(x.asked.length, 1)
})

test('기다리기는 아무것도 하지 않고, 스스로 풀리면 물음을 거둔다', async () => {
  const x = fake()
  x.window.emit('unresponsive')
  await x.asked[0].answer(1)
  x.window.emit('unresponsive')
  x.window.emit('responsive')
  assert.equal(x.asked[1].signal.aborted, true)
  await x.asked[1].answer(0)
  assert.deepEqual(x.done, [])
})

test('죽은 화면은 다시 읽기만 한다. 스스로 끝난 것은 묻지 않는다', async () => {
  const x = fake()
  x.die('clean-exit')
  assert.equal(x.asked.length, 0)
  x.die('oom')
  await x.asked[0].answer(0)
  assert.deepEqual(x.done, ['reload'])
})

test('죽은 화면은 창 닫기를, 멈춘 화면은 기다리기를 함께 묻는다', async () => {
  const x = fake()
  x.window.emit('unresponsive')
  assert.deepEqual(x.asked[0].buttons, ['화면 다시 열기', '기다리기'])
  x.die('oom')
  assert.deepEqual(x.asked[1].buttons, ['화면 다시 열기', '창 닫기'])
  await x.asked[1].answer(1)
  assert.deepEqual(x.done, ['close'])
})

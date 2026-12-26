// xterm.js 6.0.0의 조합 입력을 갈아 끼운 것. 화면 없이 입력칸과 xterm의 CompositionHelper를 흉내 낸다
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { patchIme } from '../../src/renderer/src/features/terminal/ime/patch'

function fakeTerminal(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent: string[] = []
  const listeners = new Map<string, (event: object) => void>()
  const textarea = { value: '' }
  const core = { _keyDownSeen: false, _compositionHelper: undefined as never }
  const helper = {
    _isComposing: false,
    _isSendingComposition: false,
    _compositionPosition: { start: 0 },
    _compositionView: { classList: { remove() {} } },
    _textarea: textarea,
    _coreService: { triggerDataEvent: (data: string) => void sent.push(data) },
    _finalizeComposition: (_wait: boolean) => {},
    _handleAnyTextareaChanges: () => {}
  }
  core._compositionHelper = helper as never
  patchIme({ element: { addEventListener: (type: string, cb: (event: object) => void) => listeners.set(type, cb) }, _core: core })

  const start = (): void => {
    helper._isComposing = true
    helper._compositionPosition.start = textarea.value.length
  }
  const end = (text: string): void => {
    textarea.value += text
    helper._finalizeComposition(true)
  }
  return {
    sent,
    textarea,
    helper,
    start,
    end,
    compose: (text: string) => (start(), end(text)),
    /** xterm의 CompositionHelper.keydown과 같은 갈래. 그 뒤에 xterm이 보내는 것이 then */
    key(keyCode: number, then?: () => void) {
      core._keyDownSeen = true
      if (helper._isComposing || helper._isSendingComposition) {
        if (keyCode === 229) return
        helper._finalizeComposition(false)
      }
      if (keyCode === 229) return helper._handleAnyTextareaChanges()
      then?.()
    },
    /** 키 없이 들어온 글자를 xterm이 바로 보내는 경우 */
    insert(data: string) {
      core._keyDownSeen = false
      textarea.value += data
      listeners.get('input')!({ data, inputType: 'insertText', composed: true })
      sent.push(data)
    },
    fire: (type: 'blur' | 'paste') => listeners.get(type)!({}),
    tick: () => t.mock.timers.tick(1)
  }
}

test('화면이 바빠 타이머가 밀려도 조합한 글자가 모두 순서대로 간다 (#6089)', (t) => {
  const x = fakeTerminal(t)
  for (const char of '알겠습니다') x.compose(char)
  x.key(190, () => x.sent.push('.'))
  x.tick()
  assert.deepEqual(x.sent, ['알겠습니다', '.'])
})

test('타이머가 제때 돌면 글자마다 하나씩 가고, 다음 조합 중인 글자는 섞이지 않는다', (t) => {
  const x = fakeTerminal(t)
  x.compose('안')
  x.start()
  x.textarea.value += 'ㄴ'
  x.tick()
  assert.deepEqual(x.sent, ['안'])
})

test('조합 사이에 다른 키가 와도 빠지거나 두 번 가지 않는다 (#6250)', (t) => {
  const x = fakeTerminal(t)
  x.compose('é')
  x.key(32, () => x.sent.push(' '))
  x.compose('ü')
  x.key(32, () => x.sent.push(' '))
  x.tick()
  assert.deepEqual(x.sent, ['é', ' ', 'ü', ' '])
})

test('조합 중에 Enter나 방향키를 누르면 글자를 먼저 보내고, 늦게 온 compositionend는 다시 보내지 않는다', (t) => {
  const x = fakeTerminal(t)
  x.start()
  x.textarea.value += '글'
  x.key(37, () => x.sent.push('left'))
  x.helper._finalizeComposition(true)
  x.tick()
  assert.deepEqual(x.sent, ['글', 'left'])
})

test('포커스를 잃거나 붙여넣으면 xterm이 입력칸을 비우기 전에 보낸다', (t) => {
  for (const event of ['blur', 'paste'] as const) {
    const x = fakeTerminal(t)
    x.compose('글')
    x.fire(event)
    x.textarea.value = ''
    x.tick()
    assert.deepEqual(x.sent, ['글'], event)
    t.mock.timers.reset()
  }
})

test('IME를 켠 채 친 기호가 한 번에 몰려도 한 번씩만 간다', (t) => {
  const x = fakeTerminal(t)
  for (const char of ['。', '、']) {
    x.key(229)
    x.textarea.value += char
  }
  x.tick()
  assert.deepEqual(x.sent, ['。、'])
})

test('229로 온 키 뒤에 Enter가 입력칸을 비워도 DEL을 보내지 않는다', (t) => {
  const x = fakeTerminal(t)
  x.textarea.value = '앞 글'
  x.key(229)
  x.key(13, () => {
    x.textarea.value = ''
    x.sent.push('\r')
  })
  x.tick()
  assert.deepEqual(x.sent, ['\r'])
})

test('229로 지우면 DEL을 보낸다', (t) => {
  const x = fakeTerminal(t)
  x.textarea.value = 'ab'
  x.key(229)
  x.textarea.value = 'a'
  x.tick()
  assert.deepEqual(x.sent, ['\x7f'])
})

test('키 없이 바로 들어온 글자보다 밀린 조합이 먼저 가고 두 번 가지 않는다', (t) => {
  const x = fakeTerminal(t)
  x.compose('가')
  x.insert('ABC')
  x.compose('나')
  x.tick()
  assert.deepEqual(x.sent, ['가', 'ABC', '나'])
})

test('xterm의 속이 다르면 던진다', () => {
  assert.throws(() => patchIme({ element: { addEventListener() {} }, _core: {} }), /6\.0\.0과 달라요/)
})

// 공개되지 않은 이름에 기댄다. 버전을 올리면 여기서 멈추고 갈아 끼운 것을 다시 본다
test('xterm.js는 6.0.0에 고정하고, 기대는 이름이 그대로 있다', () => {
  const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  assert.equal(JSON.parse(read('package.json')).devDependencies['@xterm/xterm'], '6.0.0')
  assert.equal(JSON.parse(read('node_modules/@xterm/xterm/package.json')).version, '6.0.0')
  const built = read('node_modules/@xterm/xterm/lib/xterm.mjs')
  const names = [
    '_compositionHelper', '_keyDownSeen', '_isComposing', '_isSendingComposition', '_compositionPosition', '_compositionView',
    '_textarea', '_coreService', '_finalizeComposition', '_handleAnyTextareaChanges', '_renderService', '_rowFactory', '_addStyle'
  ]
  for (const name of names) assert.ok(built.includes(name), name)
})

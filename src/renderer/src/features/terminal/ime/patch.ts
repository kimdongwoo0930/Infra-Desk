// xterm.js 6.0.0의 조합 입력 처리를 갈아 끼운다. 6.0.0은 "보낼 것"을 setTimeout마다 따로 정하고 취소 깃발이 하나라서,
// 화면이 바쁠 때 다음 키가 먼저 오면 글자가 빠지거나 두 번 간다.
// 공개되지 않은 이름에 기대므로 버전을 고정하고, 모양이 다르면 바로 던진다(test/terminal/ime.test.ts)
import { pendingText } from './pending'

interface Helper {
  _isComposing: boolean
  _isSendingComposition: boolean
  _compositionPosition: { start: number }
  _compositionView: { classList: { remove(name: string): void } }
  _textarea: { value: string }
  _coreService: { triggerDataEvent(data: string, wasUserInput: boolean): void }
  _finalizeComposition(waitForPropagation: boolean): void
  _handleAnyTextareaChanges(): void
}

interface InputLike {
  target: unknown
  data?: string | null
  inputType?: string
  composed?: boolean
}

export interface PatchableTerminal {
  element?: { addEventListener(type: string, listener: (event: InputLike) => void, capture: boolean): void }
  _core: { _compositionHelper?: Helper; _keyDownSeen: boolean }
}

const DEL = '\x7f'

/** 돌려준 함수는 조합 중이던 글자를 지금 내보낸다 */
export function patchIme(terminal: unknown): () => void {
  const { element, _core: core } = terminal as PatchableTerminal
  const helper = core?._compositionHelper
  if (!element || !helper?._finalizeComposition || !helper._handleAnyTextareaChanges || !helper._textarea || !helper._coreService)
    throw new Error('xterm.js의 조합 입력 처리가 6.0.0과 달라요')

  const textarea = helper._textarea
  const send = (data: string): void => helper._coreService.triggerDataEvent(data, true)
  const pending = pendingText(() => textarea.value, send)

  /** 지금까지의 글자를 당장 보낸다. 다음 키나 붙여넣기보다 앞서야 한다 */
  const flushNow = (end?: number): void => {
    helper._isSendingComposition = false
    pending.flush(end)
  }

  helper._finalizeComposition = (waitForPropagation) => {
    helper._compositionView.classList.remove('active')
    // 키 때문에 이미 보낸 조합의 compositionend는 다시 표시하지 않는다
    if (helper._isComposing) pending.mark(helper._compositionPosition.start)
    helper._isComposing = false
    if (!waitForPropagation) return flushNow()
    // 켜져 있는 동안 조합이 아닌 키가 오면 xterm이 위의 당장 보내기를 부른다
    helper._isSendingComposition = true
    setTimeout(() => {
      // 그 사이에 다음 조합이 시작됐으면 그 앞까지만
      flushNow(helper._isComposing ? helper._compositionPosition.start : undefined)
    }, 0)
  }

  // 조합이 아닌데 keyCode 229로 온 글자(IME를 켠 채 친 기호)와 지우기
  helper._handleAnyTextareaChanges = () => {
    const before = textarea.value.length
    pending.mark(before)
    // 타이머보다 먼저 온 키(공백, Enter)가 앞의 글자를 먼저 내보내게
    helper._isSendingComposition = true
    setTimeout(() => {
      // 그 사이에 다른 곳에서 보냈으면 입력칸이 짧아져도 지운 것이 아니다(Enter가 비운 것)
      if (helper._isComposing || !pending.has()) return
      const deleted = textarea.value.length < before
      flushNow()
      if (deleted) send(DEL)
    }, 0)
  }

  // 아래 셋은 xterm이 입력칸에 붙인 것보다 먼저 받도록 바깥 요소에서 잡는다
  const flushComposition = (): void => {
    if (helper._isComposing || pending.has()) helper._finalizeComposition(false)
  }
  // 다른 탭이나 창으로 가면 xterm이 입력칸을 비운다
  element.addEventListener('blur', flushComposition, true)
  element.addEventListener('paste', flushComposition, true)
  element.addEventListener(
    'input',
    (event) => {
      // xterm이 이 글자를 바로 보낸다. 앞에 밀린 것을 먼저 보내고, 이 글자는 우리 몫에서 뺀다
      if (event.inputType === 'insertText' && event.data && (!event.composed || !core._keyDownSeen))
        flushNow(textarea.value.length - event.data.length)
    },
    true
  )
  return flushComposition
}

// 붙여넣는 글은 믿지 않는다. 웹에서 복사한 글에 숨은 제어 글자가 붙여넣기 괄호를 빠져나가면 Enter 없이 실행된다.
// xterm.js 6.0.0은 지우지 않아서, xterm보다 먼저 받아 지우고 넘긴다

/**
 * 탭(09)과 줄바꿈(0A, 0D)만 남기고 C0, DEL, C1을 지운다. ESC만 지우면 Ctrl+C(03)로 괄호가 깨진다.
 * 눈에 안 보여도 제어 글자가 아닌 것(방향 바꾸기, 폭 없는 연결자)은 둔다. 한글·이모지 조합에 쓰인다
 */
export const cleanPaste = (text: string): string => text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')

/** 입력칸에 글을 곧바로 넣는 방식들. 위에서 놓친 길이 있어도 여기서 막힌다 */
const DIRECT = ['insertFromPaste', 'insertFromDrop', 'insertFromYank', 'insertFromPasteAsQuotation']

/**
 * box는 xterm이 그려진 요소의 바깥이어야 한다(xterm이 붙인 것보다 먼저 받는다).
 * flush는 조합 중이던 글자를 먼저 내보낸다. 끌어다 놓기는 받지 않는다
 */
export function guardPaste(box: HTMLElement, terminal: { paste(data: string): void }, flush: () => void): () => void {
  const stop = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
  }
  const handlers: [string, (event: Event) => void][] = [
    [
      'paste',
      (event) => {
        stop(event)
        const text = cleanPaste((event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '')
        flush()
        if (text) terminal.paste(text)
      }
    ],
    [
      'dragover',
      (event) => {
        stop(event)
        const data = (event as DragEvent).dataTransfer
        if (data) data.dropEffect = 'none'
      }
    ],
    ['drop', stop],
    [
      'beforeinput',
      (event) => {
        if (DIRECT.includes((event as InputEvent).inputType)) stop(event)
      }
    ]
  ]
  for (const [type, handler] of handlers) box.addEventListener(type, handler, true)
  return () => {
    for (const [type, handler] of handlers) box.removeEventListener(type, handler, true)
  }
}

// 배포한 화면의 CSP(style-src 'self' 'nonce-…')를 풀지 않고 xterm을 쓴다
import { getNonce } from 'get-nonce'

/** run 안에서 만드는 <style>에 nonce를 붙인다. xterm은 nonce를 받는 설정이 없다 */
export function withStyleNonce(run: () => void): void {
  const nonce = getNonce()
  if (!nonce) return run()
  const create = document.createElement
  document.createElement = function (this: Document, tag: string, options?: ElementCreationOptions) {
    const element = create.call(this, tag, options)
    if (tag === 'style') element.setAttribute('nonce', nonce)
    return element
  } as typeof document.createElement
  try {
    run()
  } finally {
    delete (document as { createElement?: unknown }).createElement
  }
}

interface RowFactory {
  _addStyle(element: HTMLElement, style: string): void
}

/**
 * 24비트 색을 xterm은 style 속성으로 적어서 CSP에 막힌다. 스크립트가 고치는 element.style은 막히지 않는다.
 * open() 뒤에 부른다
 */
export function patchCellStyle(terminal: unknown): void {
  const rows = (terminal as { _core: { _renderService: { _renderer: { value?: { _rowFactory?: RowFactory } } } } })._core
    ._renderService._renderer.value?._rowFactory
  if (!rows?._addStyle) throw new Error('xterm.js의 줄 그리기가 6.0.0과 달라요')
  rows._addStyle = (element, style) => {
    element.style.cssText += `${style};`
  }
}

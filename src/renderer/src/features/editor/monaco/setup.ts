// Monaco를 배포한 화면의 CSP 그대로 쓴다. 편집기 모듈보다 먼저 돌아야 한다.
// Monaco는 줄을 style="…"가 든 HTML로 그리는데 CSP가 그 속성을 막는다. CSP를 푸는 대신
// 속성 이름을 바꿔 넣고, 넣은 뒤에 스크립트로(element.style, 막히지 않는다) 입힌다
import { getNonce } from 'get-nonce'
import Worker from 'monaco-editor/editor/editor.worker.js?worker'

const MARK = 'data-csp-style'

/** 태그 안의 style 속성만. 파일의 글은 <가 &lt;로 바뀌어 있어 걸리지 않는다 */
export const markStyles = (html: string): string => html.replace(/(<[^<>]*?\s)style=(?=["'])/g, `$1${MARK}=`)

function applyStyles(root: ParentNode): void {
  for (const element of root.querySelectorAll<HTMLElement>(`[${MARK}]`)) {
    element.style.cssText = element.getAttribute(MARK)!
    element.removeAttribute(MARK)
  }
}

interface Policy {
  createHTML?: (value: string, ...rest: unknown[]) => string
}

self.MonacoEnvironment = {
  getWorker: () => new Worker(),
  createTrustedTypesPolicy: (_name: string, rules?: Policy) => ({
    ...rules,
    ...(rules?.createHTML && { createHTML: (value: string, ...rest: unknown[]) => markStyles(rules.createHTML!(value, ...rest)) })
  })
} as unknown as typeof self.MonacoEnvironment

const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!
Object.defineProperty(Element.prototype, 'innerHTML', {
  ...inner,
  set(this: Element, value: unknown) {
    inner.set!.call(this, value)
    if (typeof value === 'string' && value.includes(MARK)) applyStyles(this)
  }
})
const insert = Element.prototype.insertAdjacentHTML
Element.prototype.insertAdjacentHTML = function (this: Element, where: InsertPosition, html: string) {
  insert.call(this, where, html)
  if (String(html).includes(MARK)) applyStyles(this.parentElement ?? this)
}

// Monaco가 테마를 적는 <style>에 nonce를 붙인다. 나중에도 만들어서 계속 둔다
const nonce = getNonce()
if (nonce) {
  const create = document.createElement
  document.createElement = function (this: Document, tag: string, options?: ElementCreationOptions) {
    const element = create.call(this, tag, options)
    if (tag.toLowerCase() === 'style') element.setAttribute('nonce', nonce)
    return element
  } as typeof document.createElement
}

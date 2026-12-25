// 화면이나 패널이 닫힐 때 키보드 포커스가 body로 가지 않게 한다
import { useLayoutEffect, useRef } from 'react'
import { focusUnlessEntering } from './lateFocus'

const lost = (): boolean => !document.activeElement || document.activeElement === document.body

/** 지금 탭, 탭이 없으면 홈, 설정 화면이면 돌아가기 */
const fallback = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role=tab][aria-selected=true]') ??
  document.querySelector<HTMLElement>('[data-home]') ??
  document.querySelector<HTMLElement>('[data-settings-back]')

/**
 * 확인이 저절로 진행되며 포커스를 옮겨도 되는 때: 아무 데도 없거나, root 안이거나, 그 일을 시작한 버튼(data-check-start).
 * 다른 칸에 적는 글자를 가져오면 그 글이 비밀번호로 서버에 갈 수 있다
 */
export function mayTakeFocus(root: Element | null): boolean {
  if (lost()) return true
  const active = document.activeElement!
  return Boolean(root?.contains(active)) || active.hasAttribute('data-check-start')
}

/** 타이머로 늦게 포커스를 줄 때는 이것으로. 판단은 lateFocus.ts */
export const focusLate = (target: HTMLElement | null | undefined): void => focusUnlessEntering(target, document.activeElement)

/** 칸으로 갈 때. 이름표와 오류 글까지 보이게 칸 전체를 화면에 들인 뒤 포커스를 준다 */
export function focusField(field: Element | null | undefined, control = 'input, button'): void {
  if (!field) return
  field.scrollIntoView({ block: 'nearest' })
  field.querySelector<HTMLElement>(control)?.focus({ preventScroll: true })
}

/** 확인 창이나 입력 창이 떠 있는지 */
export const dialogOpen = (): boolean => document.querySelector('[role=dialog], [role=alertdialog]') !== null

/** 다시 그려진 화면에서 같은 자리를 찾는 선택자 */
function selectorOf(element: Element): string | null {
  for (const name of ['data-drop-server', 'data-drop-group', 'data-path']) {
    const value = element.getAttribute(name)
    if (value) return `[${name}="${CSS.escape(value)}"]`
  }
  if (element.hasAttribute('data-home')) return '[data-home]'
  const label = element.getAttribute('aria-label')
  return label ? `${element.tagName.toLowerCase()}[aria-label="${CSS.escape(label)}"]` : null
}

/** 화면이 바뀐 뒤 포커스가 사라졌으면 지금 탭으로 보낸다 */
export function recoverFocus(): void {
  requestAnimationFrame(() => {
    if (lost()) fallback()?.focus()
  })
}

/** 무언가를 열기 전에 부른다. 돌려준 함수는 닫은 뒤에 그 자리로 포커스를 되돌린다 */
export function rememberFocus(): () => void {
  const element = lost() ? null : (document.activeElement as HTMLElement)
  const selector = element && selectorOf(element)
  return () =>
    requestAnimationFrame(() => {
      if (!lost()) return
      const target = element?.isConnected ? element : selector ? document.querySelector<HTMLElement>(selector) : null
      target?.focus()
      if (lost()) fallback()?.focus()
    })
}

/** 안에 포커스가 있는 채로 사라지는 부분에 붙인다 */
export function useReturnFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const element = ref.current
    // 사라지기 직전에 불린다
    return () => {
      if (element?.contains(document.activeElement)) recoverFocus()
    }
  }, [])
  return ref
}

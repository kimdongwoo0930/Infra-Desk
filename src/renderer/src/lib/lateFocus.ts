// 늦게 주는 포커스를 가져와도 되는지. DOM의 타입을 쓰지 않아 코드 시험에서 그대로 돌린다

/** 글을 적거나 고르는 자리 */
const ENTRY = 'input:not([type=button]):not([type=submit]), textarea, select, [contenteditable]:not([contenteditable=false]), [role=combobox], [role=checkbox], [role=radio], [role=switch]'

/**
 * 메뉴나 단추가 포커스를 돌려놓기를 타이머로 기다린 뒤에 첫 칸으로 갈 때.
 * 그사이 사용자가 작업 영역이나 창의 칸으로 옮겨 갔으면 그대로 둔다. 적던 글(비밀번호 포함)이 다른 칸에 보이게 들어간다.
 * 타이머가 얼마나 늦을지는 PC마다 다르다
 */
export function focusUnlessEntering(
  target: { focus(): void } | null | undefined,
  active: { matches(selector: string): boolean; closest(selector: string): unknown } | null
): void {
  if (active?.matches(ENTRY) && active.closest('main, [role=dialog], [role=alertdialog]')) return
  target?.focus()
}

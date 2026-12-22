/** 한글 조합 중에 누른 키인지. 조합을 끝내는 Enter, Esc가 제출이나 닫기가 되면 안 된다 */
export const isComposing = (event: KeyboardEvent): boolean =>
  event.isComposing || event.keyCode === 229

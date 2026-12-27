// Windows·Linux에서 터미널에 입력하는 동안 앱이 가로채는 키는 복사와 붙여넣기뿐이고 나머지는 셸이 받는다.
// 맥은 ⌘C·⌘V가 메뉴로 오므로 여기를 쓰지 않는다
export type KeyAction = 'copy' | 'copy-and-unselect' | 'paste'

export interface PressedKey {
  /** 한글 상태에서도 같도록 자판의 자리로 본다 */
  code: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

/** undefined면 셸로 */
export function terminalKey({ code, ctrlKey, shiftKey, altKey, metaKey }: PressedKey, selected: boolean): KeyAction | undefined {
  if (!ctrlKey || altKey || metaKey) return
  if (code === 'KeyV') return 'paste'
  if (code !== 'KeyC') return
  if (shiftKey) return 'copy'
  // 고른 글이 없으면 ^C. 복사하면 고른 것을 풀어서 한 번 더 누르면 ^C가 가게
  return selected ? 'copy-and-unselect' : undefined
}

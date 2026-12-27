// 터미널의 복사·붙여넣기. 클립보드의 글은 IPC로 옮기지 않고 창의 복사·붙여넣기를 시킨다.
// 메뉴의 ⌘C·⌘V와 같은 길이라 붙여넣는 글은 paste.ts를 지난다
import type { Terminal } from '@xterm/xterm'

export const paste = (terminal: Terminal): void => {
  terminal.focus()
  window.api.edit('paste')
}

export const copy = (terminal: Terminal, unselect = false): void => {
  terminal.focus()
  // 창의 복사는 조금 뒤에 온다. 그 전에 고른 것을 풀면 빈 글이 된다
  if (unselect) terminal.element?.addEventListener('copy', () => setTimeout(() => terminal.clearSelection()), { once: true })
  window.api.edit('copy')
}

// 단축키 한 곳. 메뉴의 accelerator와 화면의 글이 여기서 나온다
import type { Os } from './os'

interface Shortcut {
  /** Electron의 키 이름 */
  key: string
  alt?: true
  shift?: true
  /** 맥이 아닐 때 다른 키 */
  otherKey?: string
}

const SHORTCUTS = {
  settings: { key: ',' },
  toggleLeft: { key: 'B' },
  toggleRight: { key: 'B', alt: true },
  newTerminal: { key: 'T' },
  editServer: { key: 'E' },
  closeTab: { key: 'W' },
  // ⌘W는 탭 닫기라서 창 닫기는 ⇧⌘W
  closeWindow: { key: 'W', shift: true },
  quickFind: { key: 'K' },
  openFile: { key: 'P' },
  splitTabs: { key: '\\' },
  findSetting: { key: 'F' },
  // Windows에서 Ctrl++는 Shift까지 눌러야 한다
  fontBigger: { key: '+', otherKey: '=' },
  fontSmaller: { key: '-' },
  fontReset: { key: '0' }
} satisfies Record<string, Shortcut>

export type ShortcutName = keyof typeof SHORTCUTS

export function accelerator(name: ShortcutName): string {
  const { key, alt, shift }: Shortcut = SHORTCUTS[name]
  // Electron은 더하기 키를 Plus라고 부른다
  return [alt && 'Alt', shift && 'Shift', 'CmdOrCtrl', key === '+' ? 'Plus' : key].filter(Boolean).join('+')
}

/** 화면에 적는 글. 맥은 `⌥⌘B`, 다른 OS는 `Ctrl+Alt+B` */
export function shortcutText(name: ShortcutName, os: Os): string {
  const { key, alt, shift, otherKey }: Shortcut = SHORTCUTS[name]
  const mac = os === 'mac'
  const pressed = mac ? key : (otherKey ?? key)
  const shown = pressed === '-' ? '−' : pressed
  if (mac) return `${alt ? '⌥' : ''}${shift ? '⇧' : ''}⌘${shown}`
  return ['Ctrl', alt && 'Alt', shift && 'Shift', shown].filter(Boolean).join('+')
}

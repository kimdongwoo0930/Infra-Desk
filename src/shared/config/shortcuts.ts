// 단축키 한 곳. 메뉴의 accelerator와 화면의 글이 여기서 나온다
import type { Os } from './os'

interface Shortcut {
  /** Electron의 키 이름 */
  key: string
  alt?: true
  shift?: true
  /** 맥이 아닐 때 다른 키 */
  otherKey?: string
  /** 맥이 아니면 Shift를 더한다. 터미널에서는 Ctrl+글자를 셸이 받는다 */
  otherShift?: true
  /** 맥이 아닐 때 통째로 다른 조합 */
  other?: string
}

const SHORTCUTS = {
  settings: { key: ',' },
  toggleLeft: { key: 'B', otherShift: true },
  toggleRight: { key: 'B', alt: true },
  newTerminal: { key: 'T', otherShift: true },
  editServer: { key: 'E', otherShift: true },
  closeTab: { key: 'W', otherShift: true },
  // ⌘W는 탭 닫기라서 창 닫기는 ⇧⌘W
  closeWindow: { key: 'W', shift: true, other: 'Alt+F4' },
  quickFind: { key: 'K' },
  openFile: { key: 'P' },
  save: { key: 'S' },
  splitTabs: { key: '\\' },
  findSetting: { key: 'F' },
  // Windows에서 Ctrl++는 Shift까지 눌러야 한다
  fontBigger: { key: '+', otherKey: '=' },
  fontSmaller: { key: '-' },
  fontReset: { key: '0' },
  copy: { key: 'C', otherShift: true },
  paste: { key: 'V' },
  selectAll: { key: 'A' },
  // 파일 트리에 포커스가 있을 때
  fileCopy: { key: 'C' },
  filePaste: { key: 'V' },
  filePathCopy: { key: 'C', alt: true }
} satisfies Record<string, Shortcut>

export type ShortcutName = keyof typeof SHORTCUTS

export function accelerator(name: ShortcutName, os: Os = 'mac'): string {
  const { key, alt, shift, otherShift, other }: Shortcut = SHORTCUTS[name]
  const mac = os === 'mac'
  if (!mac && other) return other
  // Electron은 더하기 키를 Plus라고 부른다
  return [alt && 'Alt', (shift || (!mac && otherShift)) && 'Shift', 'CmdOrCtrl', key === '+' ? 'Plus' : key].filter(Boolean).join('+')
}

/** 화면에 적는 글. 맥은 `⌥⌘B`, 다른 OS는 `Ctrl+Alt+B` */
export function shortcutText(name: ShortcutName, os: Os): string {
  const { key, alt, shift, otherKey, otherShift, other }: Shortcut = SHORTCUTS[name]
  const mac = os === 'mac'
  if (!mac && other) return other
  const pressed = mac ? key : (otherKey ?? key)
  const shown = pressed === '-' ? '−' : pressed
  if (mac) return `${alt ? '⌥' : ''}${shift ? '⇧' : ''}⌘${shown}`
  return ['Ctrl', alt && 'Alt', (shift || otherShift) && 'Shift', shown].filter(Boolean).join('+')
}

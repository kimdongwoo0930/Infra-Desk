import type { ReactNode } from 'react'

export type MenuEntry =
  | {
      type: 'item'
      label: string
      icon?: ReactNode
      shortcut?: string
      /** 꺼진 이유. 단축키 자리에 보인다. disabled와 같이 주면 화살표로 닿고, 눌러도 아무 일이 없다 */
      note?: string
      /** 꺼진 이유가 길면 말풍선으로. 있으면 꺼진 항목이다 (화살표로 닿고, 눌러도 아무 일이 없다) */
      tip?: string
      /** 지금 고른 항목 (아이콘 자리에 체크) */
      checked?: boolean
      danger?: boolean
      disabled?: boolean
      onSelect: () => void
    }
  | { type: 'sub'; label: string; icon?: ReactNode; disabled?: boolean; entries: MenuEntry[] }
  | { type: 'separator' }

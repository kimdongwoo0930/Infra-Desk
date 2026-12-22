import type { ReactNode } from 'react'

export type MenuEntry =
  | {
      type: 'item'
      label: string
      icon?: ReactNode
      shortcut?: string
      /** 지금 고른 항목 (아이콘 자리에 체크) */
      checked?: boolean
      danger?: boolean
      disabled?: boolean
      onSelect: () => void
    }
  | { type: 'sub'; label: string; icon?: ReactNode; disabled?: boolean; entries: MenuEntry[] }
  | { type: 'separator' }

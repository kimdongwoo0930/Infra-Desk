import { DropdownMenu } from 'radix-ui'
import type { ReactElement } from 'react'
import { MenuEntries, menuContentClass } from './MenuContent'
import type { MenuEntry } from './menuEntries'
import { useMenuSelect } from './menuSelect'

/** 버튼으로 여는 메뉴. trigger는 버튼 하나 */
export function Menu({
  trigger,
  entries,
  align = 'start'
}: {
  trigger: ReactElement
  entries: MenuEntry[]
  align?: 'start' | 'end'
}) {
  const menu = useMenuSelect()
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={4}
          collisionPadding={8}
          className={menuContentClass}
          onCloseAutoFocus={menu.onCloseAutoFocus}
        >
          <MenuEntries primitive={DropdownMenu} entries={entries} select={menu.select} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

import { ContextMenu as Primitive } from 'radix-ui'
import type { ReactElement } from 'react'
import { MenuEntries, menuContentClass } from './MenuContent'
import type { MenuEntry } from './menuEntries'
import { useMenuSelect } from './menuSelect'

/**
 * 우클릭으로 여는 메뉴. children은 요소 하나.
 * 키보드로는 그 요소에 포커스를 두고 Shift+F10을 누른다
 */
export function ContextMenu({ children, entries, onOpen }: { children: ReactElement; entries: MenuEntry[]; onOpen?: () => void }) {
  const menu = useMenuSelect()
  return (
    <Primitive.Root onOpenChange={(open) => open && onOpen?.()}>
      <Primitive.Trigger
        asChild
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
          event.preventDefault()
          // 포커스가 안쪽 요소에 있으면 그 요소의 우클릭으로 친다
          const at = event.target as HTMLElement
          const box = at.getBoundingClientRect()
          at.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 16, clientY: box.bottom - 4 })
          )
        }}
      >
        {children}
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          collisionPadding={8}
          className={menuContentClass}
          onCloseAutoFocus={menu.onCloseAutoFocus}
        >
          <MenuEntries primitive={Primitive} entries={entries} select={menu.select} />
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  )
}

// 버튼 메뉴와 우클릭 메뉴가 같은 내용을 그린다. Radix의 두 메뉴는 부품 이름이 같다
import { Check, ChevronRight } from 'lucide-react'
import type { ContextMenu, DropdownMenu } from 'radix-ui'
import { cx } from './cx'
import type { MenuEntry } from './menuEntries'
import { popupClass, popupItemClass } from './popup'
import { Tip } from './Tip'

type Primitive = typeof DropdownMenu | typeof ContextMenu

export const menuContentClass = cx(popupClass, 'max-h-(--radix-popper-available-height) w-55')

export function MenuEntries({
  primitive,
  entries,
  select
}: {
  primitive: Primitive
  entries: MenuEntry[]
  select: (action: () => void) => void
}) {
  // 두 부품의 타입이 달라서 한쪽 타입으로 맞춰 쓴다
  const Menu = primitive as typeof DropdownMenu
  return entries.map((entry, index) => {
    if (entry.type === 'separator') {
      return <Menu.Separator key={index} className="mx-0.5 my-1 h-px bg-line" />
    }
    if (entry.type === 'sub') {
      return (
        <Menu.Sub key={index}>
          <Menu.SubTrigger disabled={entry.disabled} className={cx(popupItemClass, 'h-control-sm data-[state=open]:bg-surface-hover')}>
            <span className="flex w-3.5 flex-none text-ink-secondary [&_svg]:size-3.5">{entry.icon}</span>
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            <ChevronRight className="size-3.5 flex-none text-ink-muted" />
          </Menu.SubTrigger>
          <Menu.Portal>
            <Menu.SubContent sideOffset={6} collisionPadding={8} className={menuContentClass}>
              <MenuEntries primitive={primitive} entries={entry.entries} select={select} />
            </Menu.SubContent>
          </Menu.Portal>
        </Menu.Sub>
      )
    }
    // 이유가 있는 꺼진 항목은 Radix의 disabled를 쓰지 않는다. 쓰면 화살표가 건너뛰어 이유에 닿지 못한다
    const off = Boolean((entry.disabled && entry.note) || entry.tip)
    const dim = off && 'opacity-45'
    const item = (
      <Menu.Item
        key={index}
        disabled={entry.disabled && !off}
        aria-disabled={off || undefined}
        // 기본 동작을 막으면 메뉴가 닫히지 않는다
        onSelect={(event) => (off ? event.preventDefault() : select(entry.onSelect))}
        aria-current={entry.checked || undefined}
        className={cx(popupItemClass, 'h-control-sm', off && 'cursor-not-allowed', entry.danger && 'text-danger')}
      >
        <span className={cx('flex w-3.5 flex-none [&_svg]:size-3.5', !entry.danger && 'text-ink-secondary', dim)}>
          {entry.checked ? <Check /> : entry.icon}
        </span>
        <span className={cx('min-w-0 flex-1 truncate', dim)}>{entry.label}</span>
        {entry.note ? (
          <span className="flex-none text-caption text-ink-muted">{entry.note}</span>
        ) : (
          entry.shortcut && <span className="flex-none text-code text-ink-muted">{entry.shortcut}</span>
        )}
      </Menu.Item>
    )
    // 말풍선을 위아래에 띄우면 다른 항목을 가린다
    return entry.tip ? (
      <Tip key={index} text={entry.tip} side="left">
        {item}
      </Tip>
    ) : (
      item
    )
  })
}

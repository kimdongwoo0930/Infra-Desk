// 상세 머리의 버튼과 줄의 우클릭 메뉴. 같은 규칙(changesOf)을 쓴다
import { Ellipsis, Play, RotateCw, ScrollText, Square } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Container, ContainerChange } from '../../../../shared/models/containers'
import { changesOf } from '../../../../shared/rules/containers'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { Menu } from '../../components/ui/Menu'
import type { MenuEntry } from '../../components/ui/menuEntries'
import { OffReason } from '../../components/ui/OffReason'
import { dialogOpen } from '../../lib/focus'
import { CHANGE_TEXT, request } from './actions'
import { pick, useContainersUi } from './store'

const ICONS: Record<ContainerChange, ReactNode> = { start: <Play />, stop: <Square />, restart: <RotateCw /> }

export interface ActsTarget {
  serverId: string
  container: Container
  all: readonly Container[]
  busy: ContainerChange | undefined
  /** 할 수 없는 까닭(끊김, 못 읽는 중, 없어짐) */
  off: string | undefined
}

const reasonOf = ({ busy, off }: ActsTarget): string | undefined => off ?? (busy && `${CHANGE_TEXT[busy].doing}이에요`)

/** 좁으면 하나만 남기고 ⋯ 안으로 */
export function Acts(target: ActsTarget) {
  const { serverId, container, all } = target
  const changes = changesOf(container)
  const reason = reasonOf(target)
  const folded = changes.length > 1
  // 누른 버튼이 상태가 바뀌어 사라지면 남은 버튼으로
  const root = useRef<HTMLDivElement>(null)
  const inside = useRef(false)
  const shape = changes.join(' ')
  useLayoutEffect(() => {
    if (!inside.current || dialogOpen() || (document.activeElement && document.activeElement !== document.body)) return
    root.current?.querySelector('button')?.focus()
  }, [shape])
  return (
    <div
      ref={root}
      className="flex flex-none items-center gap-1.5"
      onFocusCapture={() => (inside.current = true)}
      onBlurCapture={(event) => event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && (inside.current = false)}
    >
      {changes.map((change) => (
        <span key={change} className={cx(folded ? 'hidden @[34rem]:flex' : 'flex')}>
          <OffReason reason={reason}>
            <Button size="sm" icon={ICONS[change]} onClick={() => request(serverId, container, all, change)}>
              {CHANGE_TEXT[change].label}
            </Button>
          </OffReason>
        </span>
      ))}
      {folded && (
        <span className="flex @[34rem]:hidden">
          <Menu
            align="end"
            trigger={<IconButton label="더 보기" size="sm" icon={<Ellipsis />} />}
            entries={changes.map((change) => ({ type: 'item', label: CHANGE_TEXT[change].label, icon: ICONS[change], ...(reason && { tip: reason }), onSelect: () => request(serverId, container, all, change) }))}
          />
        </span>
      )}
    </div>
  )
}

/** 줄에서 우클릭하거나 메뉴 키를 눌렀을 때 */
export function rowEntries(target: ActsTarget): MenuEntry[] {
  const { serverId, container, all } = target
  const reason = reasonOf(target)
  const changes = changesOf(container)
  return [
    {
      type: 'item',
      label: '로그 보기',
      icon: <ScrollText />,
      onSelect: () => {
        useContainersUi.setState({ tab: 'logs' })
        pick(serverId, { id: container.id, name: container.name })
      }
    },
    ...(changes.length ? [{ type: 'separator' } as const] : []),
    ...changes.map((change): MenuEntry => ({ type: 'item', label: CHANGE_TEXT[change].label, icon: ICONS[change], ...(reason && { tip: reason }), onSelect: () => request(serverId, container, all, change) }))
  ]
}

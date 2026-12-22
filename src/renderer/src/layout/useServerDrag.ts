// 서버를 끌어서 순서와 그룹을 바꾼다. Esc로 취소
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api'
import { serversInGroup, useData } from '../stores/data'

/** 이만큼 움직여야 끌기로 본다 */
const START_DISTANCE = 5

export interface DropTarget {
  groupId: string
  /** 끄는 서버를 뺀 목록에서의 자리 */
  index: number
}

export interface Drag {
  serverId: string
  target: DropTarget | null
}

function targetAt(x: number, y: number, serverId: string): DropTarget | null {
  const element = document.elementFromPoint(x, y)
  const others = (groupId: string) =>
    serversInGroup(useData.getState().servers, groupId).filter((s) => s.id !== serverId)

  const row = element?.closest<HTMLElement>('[data-drop-server]')
  if (row) {
    const groupId = row.dataset['dropGroupId'] ?? ''
    const id = row.dataset['dropServer'] ?? ''
    const list = others(groupId)
    // 자기 자리 위에서는 지금 자리 그대로
    if (id === serverId) {
      const current = serversInGroup(useData.getState().servers, groupId).findIndex((s) => s.id === serverId)
      return { groupId, index: current }
    }
    const box = row.getBoundingClientRect()
    const index = list.findIndex((s) => s.id === id)
    return { groupId, index: index + (y > box.top + box.height / 2 ? 1 : 0) }
  }

  const header = element?.closest<HTMLElement>('[data-drop-group]')
  if (header) {
    const groupId = header.dataset['dropGroup'] ?? ''
    return { groupId, index: others(groupId).length }
  }
  return null
}

export function useServerDrag(enabled: boolean) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const stop = useRef<(() => void) | null>(null)
  /** 끌고 나서 생기는 click은 고르기로 치지 않는다 */
  const moved = useRef(false)

  useEffect(() => () => stop.current?.(), [])

  const start = (event: ReactPointerEvent, serverId: string): void => {
    if (!enabled || event.button !== 0 || event.ctrlKey) return
    const origin = { x: event.clientX, y: event.clientY }
    let current: Drag | null = null
    moved.current = false

    const move = (e: PointerEvent): void => {
      if (!current && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < START_DISTANCE) return
      moved.current = true
      current = { serverId, target: targetAt(e.clientX, e.clientY, serverId) }
      setDrag(current)
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
      window.removeEventListener('keydown', key, true)
      stop.current = null
      current = null
      setDrag(null)
    }
    const up = (): void => {
      const target = current?.target
      finish()
      if (!target) return
      const before = serversInGroup(useData.getState().servers, target.groupId).findIndex((s) => s.id === serverId)
      if (before !== target.index) void api.servers.move(serverId, target.groupId, target.index)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      finish()
    }

    stop.current?.()
    stop.current = finish
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
    window.addEventListener('keydown', key, true)
  }

  return { drag, start, wasDragged: () => moved.current }
}

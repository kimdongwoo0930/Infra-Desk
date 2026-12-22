// 서버를 끌어서 순서와 그룹을 바꾼다. Esc로 취소
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api'
import { serversInGroup, useData } from '../stores/data'

/** 이만큼 움직여야 끌기로 본다 */
const START_DISTANCE = 5
/** 목록 위아래 끝에서 이 안에 들어오면 한 화면 갱신마다 이만큼 스크롤한다 */
const SCROLL_EDGE = 28
const SCROLL_STEP = 8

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

  // 열린 탭 줄 위에 놓으면 그 서버 바로 아래
  const tabs = element?.closest<HTMLElement>('[data-drop-after]')
  if (tabs) {
    const groupId = tabs.dataset['dropGroupId'] ?? ''
    const id = tabs.dataset['dropAfter'] ?? ''
    if (id === serverId) {
      const current = serversInGroup(useData.getState().servers, groupId).findIndex((s) => s.id === serverId)
      return { groupId, index: current }
    }
    return { groupId, index: others(groupId).findIndex((s) => s.id === id) + 1 }
  }

  const header = element?.closest<HTMLElement>('[data-drop-group]')
  if (header) {
    const groupId = header.dataset['dropGroup'] ?? ''
    return { groupId, index: others(groupId).length }
  }

  // 목록 아래 빈 곳은 마지막 그룹의 끝
  const sections = element?.closest('[data-drop-list]')?.querySelectorAll<HTMLElement>('[data-drop-section]')
  const last = sections?.[sections.length - 1]
  if (last && y > last.getBoundingClientRect().bottom) {
    const groupId = last.dataset['dropSection'] ?? ''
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
    // 검색 중처럼 끌 수 없을 때도 지난 끌기의 흔적은 지운다
    moved.current = false
    if (!enabled || event.button !== 0 || event.ctrlKey) return
    const origin = { x: event.clientX, y: event.clientY }
    let current: Drag | null = null
    let pointer = origin
    let frame = 0

    const move = (e: PointerEvent): void => {
      if (!current && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < START_DISTANCE) return
      moved.current = true
      pointer = { x: e.clientX, y: e.clientY }
      update()
    }
    const update = (): void => {
      current = { serverId, target: targetAt(pointer.x, pointer.y, serverId) }
      setDrag(current)
    }
    const autoScroll = (): void => {
      frame = requestAnimationFrame(autoScroll)
      const list = current && document.querySelector<HTMLElement>('[data-drop-list]')
      if (!list) return
      const box = list.getBoundingClientRect()
      if (pointer.x < box.left || pointer.x > box.right) return
      const step = pointer.y < box.top + SCROLL_EDGE ? -SCROLL_STEP : pointer.y > box.bottom - SCROLL_EDGE ? SCROLL_STEP : 0
      const before = list.scrollTop
      list.scrollTop += step
      if (list.scrollTop !== before) update()
    }
    const finish = (): void => {
      cancelAnimationFrame(frame)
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
    autoScroll()
  }

  return { drag, start, wasDragged: () => moved.current }
}

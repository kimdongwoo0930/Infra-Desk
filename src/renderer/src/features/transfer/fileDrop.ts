// Finder·탐색기에서 끌어 온 파일. 받는 곳은 파일 트리뿐이고, 창의 다른 곳에 놓으면 아무 일도 없다
import { useEffect, useRef, useState, type DragEvent, type RefObject } from 'react'
import { dragScrollEdgePx, dragScrollStepPx } from '../../config/layout'
import { dropOpenFolderMs } from '../../config/transfer'
import { toggleFolder, useFiles, type Tree } from '../../stores/files'
import { folderFor } from '../files/entries'
import { paintedValue } from './painted'

/** 앱 안에서 끄는 것(글 등)은 파일이 아니다 */
const carriesFiles = (data: DataTransfer | null): data is DataTransfer => data?.types.includes('Files') ?? false
const ZONE = '[data-file-drop]'

/** 트리 밖으로 나갔다 */
const outside = new Set<() => void>()

/** 트리가 아닌 곳은 놓을 수 없다. 편집기나 터미널이 받기 전에 막는다 */
export function guardFileDrops(): void {
  const block = (event: globalThis.DragEvent): void => {
    if (!carriesFiles(event.dataTransfer)) return
    if (event.target instanceof Element && event.target.closest(ZONE)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'none'
    if (event.type === 'dragover') outside.forEach((leave) => leave())
  }
  for (const type of ['dragenter', 'dragover', 'drop'] as const) window.addEventListener(type, block, true)
}

/** 놓으면 받을 폴더. 놓을 수 없는 줄이면 null */
function folderAt(tree: Tree, at: EventTarget): string | null {
  if (!(at instanceof Element) || at.closest('[data-nodrop]')) return null
  const path = at.closest<HTMLElement>('[data-path]')?.dataset.path
  if (path) return folderFor(tree, path)
  // "빈 폴더예요" 같은 줄은 그 폴더
  return at.closest<HTMLElement>('[data-folder]')?.dataset.folder ?? tree.root
}

/** box 위에 파일을 끌어 오는 동안의 받을 폴더와, box에 붙일 것 */
export function useTreeDrop(serverId: string, tree: Tree, box: RefObject<HTMLElement | null>, enabled: boolean, onDrop: (folder: string, files: File[]) => void) {
  const [folder, setFolder] = useState<string | null>(null)
  const pointerY = useRef(0)
  /** 화면에 그려진 적이 있는 받을 폴더 */
  const [painted] = useState(() => paintedValue<string>((run) => void requestAnimationFrame(run)))
  /** 접힌 폴더 위에 머무는 중 */
  const waiting = useRef<{ path: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined)

  const stopWaiting = (): void => {
    clearTimeout(waiting.current?.timer)
    waiting.current = undefined
  }
  const leave = (): void => {
    painted.clear()
    stopWaiting()
    setFolder(null)
  }

  useEffect(() => {
    outside.add(leave)
    return () => {
      outside.delete(leave)
      stopWaiting()
    }
  }, [])
  useEffect(() => {
    if (!enabled) leave()
  }, [enabled])

  useEffect(() => painted.show(folder), [folder])

  // 위아래 끝에서는 저절로 굴린다
  useEffect(() => {
    if (folder === null) return
    let frame = 0
    const step = (): void => {
      frame = requestAnimationFrame(step)
      const element = box.current
      if (!element) return
      const { top, bottom } = element.getBoundingClientRect()
      if (pointerY.current < top + dragScrollEdgePx) element.scrollTop -= dragScrollStepPx
      else if (pointerY.current > bottom - dragScrollEdgePx) element.scrollTop += dragScrollStepPx
    }
    step()
    return () => cancelAnimationFrame(frame)
  }, [folder === null])

  /** 접힌 폴더의 줄 위에 잠깐 있으면 펼친다 */
  const wait = (at: EventTarget): void => {
    const path = at instanceof Element ? at.closest<HTMLElement>('[data-path][aria-expanded="false"]')?.dataset.path : undefined
    if (path === waiting.current?.path) return
    stopWaiting()
    if (path === undefined) return
    const timer = setTimeout(() => {
      if (!useFiles.getState().trees[serverId]?.expanded[path]) toggleFolder(serverId, path)
    }, dropOpenFolderMs)
    waiting.current = { path, timer }
  }

  const over = (event: DragEvent): void => {
    if (!carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    pointerY.current = event.clientY
    // 창(대화상자)이 떠 있는 동안은 놓지 못한다
    const to = enabled && !document.querySelector('[role="dialog"], [role="alertdialog"]') ? folderAt(tree, event.target) : null
    event.dataTransfer.dropEffect = to === null ? 'none' : 'copy'
    setFolder(to)
    if (to === null) stopWaiting()
    else wait(event.target)
  }

  return {
    folder,
    handlers: {
      'data-file-drop': true,
      onDragEnter: over,
      onDragOver: over,
      onDragLeave(event: DragEvent) {
        // 자식 줄 사이를 지나는 것은 나간 것이 아니다
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) leave()
      },
      onDrop(event: DragEvent) {
        if (!carriesFiles(event.dataTransfer)) return
        event.preventDefault()
        // 놓는 순간의 자리가 아니라 보이던 폴더. 저절로 굴러가는 중에는 둘이 다르고,
        // 브라우저는 놓기 바로 앞에 새 자리의 dragenter를 보내 표시를 바꿔 놓는다
        const to = enabled ? (painted.get() ?? folder) : null
        leave()
        if (to !== null) onDrop(to, [...event.dataTransfer.files])
      }
    }
  }
}

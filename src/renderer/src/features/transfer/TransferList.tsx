// 파일 패널 아래의 전송 목록. 고른 서버의 것만
import { Check, FolderSearch, FolderTree, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { revealLabel } from '../../../../shared/config/os'
import { revealed } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { transferListMaxPx } from '../../config/transfer'
import { useFiles } from '../../stores/files'
import { inside } from '../files/entries'
import { active, detailText, detailTitle, ordered, summaryText, wordsOf } from './format'
import { cancelAll, cancelTransfer, clearDone, removeTransfer, reveal, useTransfers, type Row } from './store'
import { showInTree } from './uploaded'

export function TransferList({ serverId }: { serverId: string }) {
  const all = useTransfers((s) => s.rows)
  const list = useRef<HTMLUListElement>(null)
  /** 지금 보이는 차례 */
  const seen = useRef<number[]>([])
  const [, redraw] = useState(0)
  const mine = all.filter((row) => row.serverId === serverId)
  // 누르려는 단추가 자리를 옮기지 않게
  const held = list.current !== null && (list.current.matches(':hover') || list.current.contains(document.activeElement))
  const rows = ordered(mine, held ? seen.current : undefined)
  const newest = Math.max(0, ...mine.map((row) => row.id))
  useLayoutEffect(() => {
    seen.current = rows.map((row) => row.id)
  })
  // 새 줄이 생기면 보이게 굴린다
  useLayoutEffect(() => {
    const box = list.current
    if (!box || held) return
    const line = box.querySelector<HTMLElement>(`[data-transfer="${newest}"]`)
    if (line && (line.offsetTop < box.scrollTop || line.offsetTop + line.offsetHeight > box.scrollTop + box.clientHeight)) box.scrollTop = line.offsetTop
  }, [newest])
  const release = (): void => {
    const box = list.current
    const focused = document.activeElement
    // 마우스로 눌러서 남은 포커스는 놓는다. 키보드로 온 것은 둔다
    if (box?.contains(focused) && focused instanceof HTMLElement && !focused.matches(':focus-visible')) focused.blur()
    redraw((n) => n + 1)
  }
  if (!rows.length) return null
  const running = rows.some(active)
  return (
    <section aria-label="전송" className="flex flex-none flex-col gap-2 border-t border-line px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-small">
        <h3 className="font-bold">전송</h3>
        <span className="min-w-0 flex-1 truncate text-ink-muted">{summaryText(rows)}</span>
        <Button size="sm" variant="ghost" onClick={() => (running ? cancelAll(serverId) : clearDone(serverId))}>
          {running ? '모두 취소' : '지우기'}
        </Button>
      </div>
      <ul
        ref={list}
        onMouseLeave={release}
        onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && redraw((n) => n + 1)}
        className="relative flex flex-col gap-2.5 overflow-y-auto"
        style={{ maxHeight: transferListMaxPx }}
      >
        {rows.map((row) => (
          <Line key={row.id} row={row} />
        ))}
      </ul>
    </section>
  )
}

/** 트리의 맨 위 폴더 아래면 거기서부터, 아니면 전체 경로 */
function placeText(folder: string, root: string | undefined): string {
  if (!root || folder === root || !inside(folder, root)) return folder
  return folder.slice(root === '/' ? 1 : root.length + 1)
}

function Line({ row }: { row: Row }) {
  const name = revealed(row.name)
  const up = row.direction === 'upload'
  const root = useFiles((s) => s.trees[row.serverId]?.root)
  const title = `${wordsOf(row.direction).noun} · ${name} → ${revealed(up ? placeText(row.folder ?? '', root) : row.to)}`
  const busy = active(row)
  const stopped = row.state === 'stopped'
  const detail = detailText(row, row.speed)
  return (
    // 막대가 없는 끝난 줄도 도는 줄과 높이가 같게
    <li data-transfer={row.id} className="flex min-h-12.5 flex-none flex-col gap-1">
      <div className="flex items-center gap-2 text-small">
        <span className="min-w-0 flex-1 truncate" title={title}>
          {title}
        </span>
        {row.state === 'done' ? (
          <Check aria-label="끝" className="size-3 flex-none text-success" />
        ) : (
          busy && <span className="flex-none text-ink-secondary tabular-nums">{row.percent}%</span>
        )}
        <button
          type="button"
          aria-label={`${name} ${busy ? `${wordsOf(row.direction).noun} 취소` : '목록에서 지우기'}`}
          title={busy ? '취소' : '목록에서 지우기'}
          onClick={() => (busy ? cancelTransfer(row.id) : removeTransfer(row.id))}
          className="flex size-5 flex-none cursor-pointer items-center justify-center rounded-sm text-ink-muted hover:bg-surface-hover hover:text-ink"
        >
          <X className="size-3" />
        </button>
      </div>
      {(busy || stopped) && (
        <div role="progressbar" aria-label={`${name} ${wordsOf(row.direction).noun}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={row.percent} className="h-1 overflow-hidden rounded-full bg-line">
          <div className={cx('h-full rounded-full', stopped ? 'bg-danger' : 'bg-accent')} style={{ width: `${row.percent}%` }} />
        </div>
      )}
      <div className="flex items-center gap-2 text-small">
        <span className={cx('min-w-0 flex-1 tabular-nums', stopped ? 'line-clamp-2 text-danger' : 'truncate text-ink-muted')} title={detailTitle(row, detail)}>
          {detail}
        </span>
        {row.state === 'done' && (
          // 줄이 높아지지 않게 글 높이에 맞춘 단추
          <button
            type="button"
            aria-label={up ? '트리에서 보기' : revealLabel(window.api.os)}
            title={up ? '트리에서 보기' : revealLabel(window.api.os)}
            onClick={() => void (up ? showInTree(row) : reveal(row.id))}
            className="-my-0.5 flex size-5 flex-none cursor-pointer items-center justify-center rounded-sm text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {up ? <FolderTree className="size-3.5" /> : <FolderSearch className="size-3.5" />}
          </button>
        )}
      </div>
    </li>
  )
}

// 파일 패널 아래의 전송 목록. 고른 서버의 것만
import { Check, FolderSearch, FolderTree, Lock, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { computerName, revealLabel } from '../../../../shared/config/os'
import { revealed } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { transferListMaxPx } from '../../config/transfer'
import { useFiles } from '../../stores/files'
import { inside } from '../files/entries'
import { actionOf, active, besides, detailText, detailTitle, firstNew, ordered, summaryText, toneOf, wordsOf } from './format'
import { cancelAll, cancelTransfer, clearDone, removeTransfer, resumeAll, resumeTransfer, retryAsAdmin, reveal, useTransfers, type Row } from './store'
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
  /** 굴릴지 정할 때 이미 본 가장 새 줄 */
  const known = useRef({ serverId, newest })
  useLayoutEffect(() => {
    seen.current = rows.map((row) => row.id)
  })
  // 새 줄이 생기면 보이게 굴린다. 한꺼번에 생겼으면 먼저 옮기는 첫 줄로
  useLayoutEffect(() => {
    const before = known.current
    known.current = { serverId, newest }
    const box = list.current
    if (!box || held || before.serverId !== serverId) return
    const added = firstNew(mine.map((row) => row.id), before.newest)
    if (added === undefined) return
    const line = box.querySelector<HTMLElement>(`[data-transfer="${added}"]`)
    if (line && (line.offsetTop < box.scrollTop || line.offsetTop + line.offsetHeight > box.scrollTop + box.clientHeight)) box.scrollTop = line.offsetTop
  }, [serverId, newest])
  /** 지워 달라고 한 줄 */
  const leaving = useRef(new Set<number>())
  const release = (): void => {
    const box = list.current
    const focused = document.activeElement
    // 마우스로 눌러서 남은 포커스는 놓는다. 키보드로 온 것은 둔다
    if (box?.contains(focused) && focused instanceof HTMLElement && !focused.matches(':focus-visible')) focused.blur()
    redraw((n) => n + 1)
  }
  if (!rows.length) return null
  const running = rows.some(active)
  const paused = rows.filter((row) => row.state === 'paused').length
  return (
    <section aria-label="전송" className="flex flex-none flex-col gap-2 border-t border-line px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-small">
        <h3 className="font-bold">전송</h3>
        <span className="min-w-0 flex-1 truncate text-ink-muted" title={summaryText(rows)}>
          {summaryText(rows)}
        </span>
        {paused > 1 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={(event) => {
              // 단추가 없어진다. 키보드로 눌렀으면 첫 줄에 남긴다
              if (event.detail === 0) focusClose(list.current, rows[0]?.id)
              void resumeAll(serverId)
            }}
          >
            모두 이어서
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={(event) => {
            if (running) return cancelAll(serverId)
            // 다 지워지면 이 칸이 없어진다
            if (event.detail === 0) focusTree()
            clearDone(serverId)
          }}
        >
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
          <Line
            key={row.id}
            row={row}
            onClose={(keyboard) => {
              if (!active(row)) leaving.current.add(row.id)
              // 키보드로 눌렀으면 포커스를 다음 줄의 ×로. 지우는 것이고 마지막이면 파일 트리로
              if (keyboard) {
                const next = besides(rows.map((one) => one.id), leaving.current, row.id)
                if (next !== undefined) focusClose(list.current, next)
                else if (!active(row)) focusTree()
              }
              if (active(row)) cancelTransfer(row.id)
              else removeTransfer(row.id)
            }}
          />
        ))}
      </ul>
    </section>
  )
}

const focusClose = (box: HTMLElement | null, id: number | undefined): void => box?.querySelector<HTMLElement>(`[data-transfer="${id}"] [data-close]`)?.focus()
const focusTree = (): void => document.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]')?.focus()

const barColors = { danger: 'bg-danger', plain: 'bg-ink-muted', warning: 'bg-warning', going: 'bg-accent' }
const textColors = { danger: 'text-danger', plain: 'text-ink-muted', warning: 'text-warning', going: 'text-ink-muted' }

/** 트리의 맨 위 폴더 아래면 거기서부터, 아니면 전체 경로 */
function placeText(folder: string, root: string | undefined): string {
  if (!root || folder === root || !inside(folder, root)) return folder
  return folder.slice(root === '/' ? 1 : root.length + 1)
}

function Line({ row, onClose }: { row: Row; onClose: (keyboard: boolean) => void }) {
  const name = revealed(row.name)
  const up = row.direction === 'upload'
  const root = useFiles((s) => s.trees[row.serverId]?.root)
  const verb = wordsOf(row.direction).noun
  const place = revealed(up ? placeText(row.folder ?? '', root) : row.to)
  const title = `${verb} · ${name} → ${place}`
  const busy = active(row)
  const stopped = row.state === 'stopped'
  const held = row.state === 'paused' || row.state === 'asking'
  const here = computerName(window.api.os)
  const detail = detailText(row, row.speed, here)
  const tone = toneOf(row)
  const action = actionOf(row)
  return (
    // 막대가 없는 끝난 줄도 도는 줄과 높이가 같게
    <li data-transfer={row.id} className="flex min-h-12.5 flex-none flex-col gap-1">
      <div className="flex items-center gap-2 text-small">
        <span className="min-w-0 flex-1 truncate" title={title}>
          {verb} ·{' '}
          {/* 창 없이 받는 서버에서도 나만 읽게 되는 것을 알 수 있게 */}
          {row.admin && (
            <span title={row.direction === 'download' ? `관리자 권한 · 이 ${computerName(window.api.os)}에서 나만 읽을 수 있어요` : '관리자 권한'} className="mr-1 text-ink-muted">
              <Lock aria-hidden="true" className="inline size-3 align-[-1px]" />
              <span className="sr-only">관리자 권한 </span>
            </span>
          )}
          {name} → {place}
        </span>
        {row.state === 'done' ? (
          <Check aria-label="끝" className="size-3 flex-none text-success" />
        ) : (
          // 멈춘 줄의 퍼센트는 아래 글에 있다
          busy && !held && <span className="flex-none text-ink-secondary tabular-nums">{row.percent}%</span>
        )}
        <button
          type="button"
          data-close
          aria-label={`${name} ${busy ? `${wordsOf(row.direction).noun} 취소` : '목록에서 지우기'}`}
          title={busy ? '취소' : '목록에서 지우기'}
          onClick={(event) => onClose(event.detail === 0)}
          className="flex size-5 flex-none cursor-pointer items-center justify-center rounded-sm text-ink-muted hover:bg-surface-hover hover:text-ink"
        >
          <X className="size-3" />
        </button>
      </div>
      {(busy || stopped) && (
        <div role="progressbar" aria-label={`${name} ${wordsOf(row.direction).noun}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={row.percent} className="h-1 overflow-hidden rounded-full bg-line">
          <div className={cx('h-full rounded-full', barColors[tone])} style={{ width: `${row.percent}%` }} />
        </div>
      )}
      <div className="flex items-center gap-2 text-small">
        <span className={cx('min-w-0 flex-1 tabular-nums', stopped || held ? 'line-clamp-2 break-keep' : 'truncate', textColors[tone])} title={detailTitle(row, detail)}>
          {detail}
        </span>
        {action && (
          <Button
            size="sm"
            // 글이 두 줄이어도 단추는 한 줄
            className="flex-none"
            aria-label={`${name} ${action.label}`}
            title={action.hint}
            onClick={(event) => {
              // 누르면 단추가 없어진다. 포커스는 같은 줄에 남긴다
              if (event.detail === 0) event.currentTarget.closest('li')?.querySelector<HTMLElement>('[data-close]')?.focus()
              void (action.admin ? retryAsAdmin(row) : resumeTransfer(row, action.answer, action.answer && row.ask?.count))
            }}
          >
            {action.label}
          </Button>
        )}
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

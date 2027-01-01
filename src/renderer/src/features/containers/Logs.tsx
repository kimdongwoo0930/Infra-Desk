// 상세의 "로그". 보일 때만 흐르고, 돌아오면 마지막 때부터 잇는다. 맨 아래에 있을 때만 따라 내려간다.
// 로그의 글은 이 화면의 메모리에만 있다(앱이 켜진 동안 마지막으로 본 하나)
import { ArrowDown, ChevronDown, ChevronUp, Ellipsis, Search } from 'lucide-react'
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Server } from '../../../../shared/models'
import type { Container, ContainerReadProblem } from '../../../../shared/models/containers'
import { overlapOf } from '../../../../shared/rules/logs'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { blockComposingEnter } from '../../components/ui/TextInput'
import { Menu } from '../../components/ui/Menu'
import { logDwellMs } from '../../config/lists'
import { dialogOpen } from '../../lib/focus'
import { monthDay, sameDay } from '../../lib/format'
import { notify } from '../../stores/notices'
import { askContainers } from '../sudo/ask'
import { fileText, find, heldOf, pieces, receive, release, skippedText, type Held, type Row } from './logsModel'
import { noticeOf } from './rules'
import { useContainersUi } from './store'
import { useShown } from './useShown'

type State =
  | { kind: 'opening' | 'open' }
  /** root로 여는 차례를 기다린다. until에 연다 */
  | { kind: 'waiting'; until: number }
  | { kind: 'stopped'; exit?: number }
  | { kind: 'lost'; at: number }
  | { kind: 'problem'; problem: ContainerReadProblem; at: number }

/** 탭을 바꿨다 돌아와도 이어 받게 마지막으로 본 것 하나. at은 위를 읽던 자리: 맨 위에 보이던 줄과 그 줄에서의 거리 */
let kept: { of: string; held: Held; at?: { seq: number; offset: number } } | undefined

const lastStamp = (rows: readonly Row[]): string | undefined => rows.findLast((row) => row.at !== undefined)?.at

export function Logs({ server, container, connected, gone: missing, readAt, mac, toolbar, denied }: { server: Server; container: Container; connected: boolean; gone: boolean; readAt: number | undefined; mac: boolean; toolbar: HTMLElement | null; denied: boolean }) {
  const of = `${server.id} ${container.id}`
  const [rows, setRows] = useState<Row[]>(() => (kept?.of === of ? kept.held.rows : []))
  const held = useRef<Held>(kept?.of === of ? kept.held : heldOf())
  const [state, setState] = useState<State>({ kind: 'opening' })
  const [attempt, setAttempt] = useState(0)
  const live = useContainersUi((s) => s.live)
  const stamps = useContainersUi((s) => s.stamps)
  const wrap = useContainersUi((s) => s.wrap)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const shown = useShown(root)
  const box = useRef<HTMLDivElement>(null)
  const atBottom = useRef(!(kept?.of === of && kept.at))
  /** 위를 읽는 동안 새로 온 줄 */
  const [fresh, setFresh] = useState(0)

  const put = (next: Held): void => {
    held.current = next
    kept = { of, held: next, ...(kept?.of === of && kept.at && { at: kept.at }) }
    setRows(next.rows)
  }
  /** 받은 줄 모두(화면에 아직 올리지 않은 것까지) */
  const newest = (): Row[] => (held.current.later.length ? held.current.later : held.current.rows)

  useEffect(() => {
    // 없어진 것은 받아 둔 줄만 둔다
    if (!shown || !connected || missing) return
    // 끄면 그 자리에서 멈춘다. 처음이면 한 번은 읽는다
    if (!live && held.current.rows.length > 0) return
    let stream: ReturnType<typeof api.containers.logs> | undefined
    let gone = false
    const timer = setTimeout(
      () => {
        const since = lastStamp(newest())
        // 때가 적힌 줄이 없으면 처음부터 다시 받는다
        if (!since) put(heldOf())
        const seen = since ? overlapOf(newest()) : undefined
        setState({ kind: 'opening' })
        stream = api.containers.logs(server.id, container.id, { follow: live, ...(since && { since }) }, (batch) => {
          if (gone) return
          if (batch.waitMs !== undefined) return setState({ kind: 'waiting', until: Date.now() + batch.waitMs })
          const next = receive(held.current, batch.lines, seen, !atBottom.current)
          if (next.added > 0 && !atBottom.current) setFresh((n) => n + next.added)
          if (next.added > 0 || batch.lines.length > 0) put(next.held)
          if (batch.ended === 'stopped') setState({ kind: 'stopped', ...(batch.exit !== undefined && { exit: batch.exit }) })
          else if (batch.ended === 'lost') setState({ kind: 'lost', at: Date.now() })
          else setState({ kind: 'open' })
        })
        void stream.opened.then((got) => {
          if (gone) return
          if (got.state !== 'ok') setState({ kind: 'problem', problem: got, at: Date.now() })
          else setState((now) => (now.kind === 'opening' || now.kind === 'waiting' ? { kind: 'open' } : now))
        })
      },
      held.current.rows.length > 0 ? 0 : logDwellMs
    )
    return () => {
      gone = true
      clearTimeout(timer)
      stream?.close()
    }
    // 다시 시작했으면(startedAt) 이어서 받는다
  }, [server.id, container.id, container.startedAt, live, shown, connected, missing, attempt])

  // 끊겼거나 권한이 없던 것은 목록을 다시 읽었을 때 한 번 더 해 본다. main은 안 될 것에 sudo를 띄우지 않는다
  useEffect(() => {
    if (readAt === undefined) return
    const again = state.kind === 'lost' || (state.kind === 'problem' && (state.problem.state === 'denied' || (state.problem.state === 'failed' && (state.problem.why === 'lost' || state.problem.why === 'resting'))))
    if (again && readAt > (state as { at: number }).at) setAttempt((n) => n + 1)
  }, [readAt])

  /** 맨 아래에 왔다: 모아 둔 새 줄을 올린다 */
  const arrived = (): void => {
    atBottom.current = true
    setFresh(0)
    if (kept?.of === of) delete kept.at
    if (held.current.later.length) put(release(held.current))
  }
  const toBottom = (): void => {
    arrived()
    const element = box.current
    if (element) element.scrollTop = element.scrollHeight
  }
  // 위를 읽다 다녀온 자리로
  const restored = useRef(false)
  useLayoutEffect(() => {
    const element = box.current
    if (restored.current || !element) return
    restored.current = true
    const at = kept?.of === of ? kept.at : undefined
    const line = at && element.querySelector<HTMLElement>(`[data-seq="${at.seq}"]`)
    if (!at || !line) return
    line.scrollIntoView({ block: 'start' })
    element.scrollTop += at.offset
  })
  useLayoutEffect(() => {
    if (atBottom.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [rows, stamps, wrap, state.kind, shown])

  // 화면 밖이던 줄이 배치되면서 높이가 늘면 맨 아래에 다시 붙인다
  const [linesBox, setLinesBox] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!linesBox) return
    const watch = new ResizeObserver(() => {
      if (atBottom.current && box.current) box.current.scrollTop = box.current.scrollHeight
    })
    watch.observe(linesBox)
    // 알림이 떠서 보이는 높이가 줄어도
    if (box.current) watch.observe(box.current)
    return () => watch.disconnect()
  }, [linesBox])

  const onScroll = (): void => {
    const element = box.current!
    // 가려진 것은 재지 않는다
    if (element.clientHeight === 0) return
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 8) return arrived()
    atBottom.current = false
    // 맨 위에 보이는 줄을 반씩 좁혀 찾는다
    const lines = element.querySelectorAll<HTMLElement>('[data-seq]')
    const top = element.getBoundingClientRect().top
    let from = 0
    let to = lines.length - 1
    while (from < to) {
      const middle = (from + to) >> 1
      if (lines[middle]!.getBoundingClientRect().bottom > top) to = middle
      else from = middle + 1
    }
    const line = lines[from]
    if (line && kept?.of === of) kept.at = { seq: Number(line.dataset['seq']), offset: top - line.getBoundingClientRect().top }
  }

  // 찾기. 지금 것은 줄과 그 줄에서의 차례로 기억한다. 처음에는 가장 새 것
  const [query, setQuery] = useState('')
  const { found, more } = useMemo(() => find(rows, query), [rows, query])
  const [current, setCurrent] = useState<{ seq: number; nth: number }>()
  const at = current ? found.findIndex((one) => one.seq === current.seq && one.nth === current.nth) : -1
  const index = at >= 0 ? at : found.length - 1
  const chosen = found[index]
  /** 옮겨 달라고 한 때만 그 자리로 간다. 줄이 와서 끌려가지 않게 */
  const [jump, setJump] = useState(0)
  const move = (by: 1 | -1): void => {
    if (found.length === 0) return
    setCurrent(found[(index + by + found.length) % found.length])
    setJump((n) => n + 1)
  }
  useLayoutEffect(() => {
    if (!jump) return
    const mark = box.current?.querySelector('mark[data-current]')
    if (!mark) return
    mark.scrollIntoView({ block: 'center' })
    onScroll()
  }, [jump])

  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!shown) return
    const onKey = (event: KeyboardEvent): void => {
      const mod = window.api.os === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!mod || event.altKey || event.shiftKey || event.code !== 'KeyF' || dialogOpen()) return
      event.preventDefault()
      field.current?.focus()
      field.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown])

  const save = async (): Promise<void> => {
    const result = await api.containers.saveLog(server.id, container.id, fileText(held.current.rows, stamps))
    notify(result.ok ? { tag: 'log-saved', tone: 'success', title: '로그를 저장했어요', body: result.value } : { tag: 'log-saved', tone: 'warning', title: result.message })
  }

  const tools = (
    <>
      <label className="flex h-control-sm w-43 items-center gap-1.5 rounded-sm border border-line-control bg-surface-input px-2 focus-within:border-accent">
        <Search aria-hidden="true" className="size-3.5 flex-none text-ink-muted" />
        <input
          ref={field}
          type="text"
          spellCheck={false}
          aria-label="로그에서 찾기"
          placeholder="로그에서 찾기"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            // 처음 찾은 때의 것을 붙든다. 새 줄에 맞는 것이 와도 보던 것이 그대로
            setCurrent(find(held.current.rows, event.target.value).found.at(-1))
            setJump((n) => n + 1)
          }}
          onKeyDown={(event) => {
            if (blockComposingEnter(event)) return
            if (event.key === 'Enter') move(event.shiftKey ? 1 : -1)
            else if (event.key === 'Escape' && query) {
              // 상세를 닫지 않고 찾기만 지운다
              event.stopPropagation()
              setQuery('')
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-small outline-none placeholder:text-ink-muted"
        />
      </label>
      {query && (
        <span className="flex items-center gap-0.5">
          <span role="status" className="text-small whitespace-nowrap text-ink-muted tabular-nums">
            {found.length === 0 ? '없어요' : `${index + 1}/${found.length.toLocaleString('ko-KR')}${more ? '개 넘게' : ''}`}
          </span>
          <IconButton label="앞의 것" size="sm" icon={<ChevronUp />} onClick={() => move(-1)} />
          <IconButton label="다음 것" size="sm" icon={<ChevronDown />} onClick={() => move(1)} />
        </span>
      )}
      <Button size="sm" aria-pressed={live} onClick={() => useContainersUi.setState({ live: !live })} className={cx(live && 'border-accent bg-accent-soft')}>
        실시간
      </Button>
      <Menu
        align="end"
        trigger={<IconButton label="더 보기" size="sm" icon={<Ellipsis />} />}
        entries={[
          { type: 'item', label: '시각 보이기', checked: stamps, onSelect: () => useContainersUi.setState({ stamps: !stamps }) },
          { type: 'item', label: '줄 바꿈', checked: wrap, onSelect: () => useContainersUi.setState({ wrap: !wrap }) },
          { type: 'separator' },
          { type: 'item', label: '지금 보이는 줄 저장', disabled: rows.length === 0, onSelect: () => void save() }
        ]}
      />
    </>
  )

  // docker가 한 말만 오고 끝났으면 읽지 못한 것이다
  const refused = state.kind === 'stopped' && state.exit !== 0 && rows.every((row) => row.at === undefined && row.skipped === undefined)
  let center: ReactNode
  if (state.kind === 'problem' && rows.length === 0) {
    const notice = state.problem.state === 'gone' ? { title: '지금은 없는 컨테이너예요' } : noticeOf(state.problem, server, mac)
    center = (
      <Note title={notice.title === '컨테이너를 읽지 못했어요' ? '로그를 읽지 못했어요' : notice.title} detail={'detail' in notice ? notice.detail : undefined}>
        {'action' in notice && notice.action === 'password' && !denied && (
          <Button size="sm" onClick={() => void askContainers(server.id).then(() => setAttempt((n) => n + 1))}>
            비밀번호 입력
          </Button>
        )}
        {'action' in notice && notice.action === 'retry' && (
          <Button size="sm" onClick={() => void api.containers.refresh(server.id).then(() => setAttempt((n) => n + 1))}>
            다시 확인
          </Button>
        )}
      </Note>
    )
  } else if (state.kind === 'waiting' && rows.length === 0) center = <Waiting until={state.until} />
  else if (refused) center = <Note title="로그를 읽을 수 없어요" detail={rows.map((row) => row.text).join('\n') || undefined} />
  else if (rows.length === 0) center = <Note title={state.kind === 'opening' && !missing ? '로그를 읽는 중' : '로그가 없어요'} />

  // 잠금, 시간이 지나 잊은 비밀번호로 멈춘 것은 끊긴 것이 아니다
  const locked = (denied || (state.kind === 'problem' && state.problem.state === 'denied')) && (state.kind === 'lost' || state.kind === 'problem') && rows.length > 0 && live
  const strip = (state.kind === 'stopped' || missing) && live && !refused && rows.length > 0 ? '여기서 멈췄어요' : locked ? '관리자 권한이 필요해서 멈췄어요' : (state.kind === 'lost' || (state.kind === 'problem' && rows.length > 0)) && live ? '연결이 끊겨 멈췄어요' : undefined

  return (
    <div ref={setRoot} className="relative flex min-h-0 flex-1 flex-col pb-[var(--notice-space,0px)]">
      {toolbar && createPortal(tools, toolbar)}
      {center ?? (
        <div ref={box} onScroll={onScroll} tabIndex={0} role="log" aria-live="off" aria-label={`${revealed(container.name)}의 로그`} className={cx('relative min-h-0 flex-1 overflow-auto py-2 font-mono text-small select-text', !wrap && 'overflow-x-auto')}>
          <div ref={setLinesBox} className={cx(!wrap && 'w-max min-w-full')}>
            {rows.map((row, i) => {
              const before = i > 0 ? rows[i - 1]!.at : undefined
              const day = row.at && before && !sameDay(Date.parse(before), Date.parse(row.at)) ? monthDay(Date.parse(row.at)) : undefined
              return (
                <Fragment key={row.seq}>
                  {day && <div className="px-5 py-1 text-caption text-ink-muted">{day}</div>}
                  <Line row={row} stamps={stamps} wrap={wrap} query={query} current={chosen?.seq === row.seq ? chosen.nth : undefined} />
                </Fragment>
              )
            })}
          </div>
        </div>
      )}
      {strip && (
        <div role="status" className="flex flex-none items-center gap-2 border-t border-line bg-surface-sunken px-5 py-1 text-small text-ink-muted">
          <span className="min-w-0 flex-1">{strip}</span>
          {locked && !denied && (
            <Button size="sm" onClick={() => void askContainers(server.id).then((ok) => ok && setAttempt((n) => n + 1))}>
              비밀번호 입력
            </Button>
          )}
        </div>
      )}
      {fresh > 0 && (
        <Button size="sm" icon={<ArrowDown />} onClick={toBottom} className="absolute bottom-[calc(var(--notice-space,0px)+36px)] left-1/2 -translate-x-1/2 bg-surface shadow-pop">
          새 줄 {fresh.toLocaleString('ko-KR')}개
        </Button>
      )}
    </div>
  )
}

const two = (n: number): string => String(n).padStart(2, '0')
/** 이 컴퓨터의 시간. 날은 줄 사이에 따로 적는다 */
const timeOf = (at: string): string => {
  const date = new Date(at)
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

/** 고정폭에서 두 칸쯤 차지하는 글자(한글, 한자, 전각) */
const WIDE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/g

/** 한 줄의 폭(칸). 시각과 "…(잘림)"까지 */
const columns = (row: Row, stamps: boolean): number => row.text.length + (row.text.match(WIDE)?.length ?? 0) + (stamps && row.at ? 10 : 0) + (row.cut ? 8 : 0)

const Line = memo(function Line({ row, stamps, wrap, query, current }: { row: Row; stamps: boolean; wrap: boolean; query: string; current: number | undefined }) {
  if (row.skipped !== undefined) return <div data-seq={row.seq} className="px-5 py-0.5 text-center font-sans text-caption text-warning">{skippedText(row.skipped)}</div>
  return (
    // 화면 밖의 줄은 배치하지 않는다. 5,000줄이 모두 길고 색칠이 많아도 멎지 않게.
    // 줄을 안 바꿀 때는 글자 수로 폭을 알려 준다: 가로 스크롤의 폭이 보이는 줄만 따라 흔들리지 않게
    <div data-seq={row.seq} className="flex gap-3 px-5 leading-5 [contain-intrinsic-block-size:auto_20px] [content-visibility:auto]" style={wrap ? undefined : { containIntrinsicInlineSize: `auto ${columns(row, stamps)}ch` }}>
      {stamps && row.at && (
        <span title={row.at} className="flex-none text-ink-muted tabular-nums">
          {timeOf(row.at)}
        </span>
      )}
      <span className={cx(wrap ? 'min-w-0 break-all whitespace-pre-wrap' : 'whitespace-pre', row.at === undefined && 'text-warning')}>
        {pieces(row.text, query).map((piece, i) => {
          const tone = piece.tone === 'danger' ? 'text-danger' : piece.tone === 'warning' ? 'text-warning' : undefined
          return piece.found === undefined ? (
            <span key={i} className={tone}>
              {piece.text}
            </span>
          ) : (
            <mark key={i} {...(piece.found === current && { 'data-current': true })} className={cx('rounded-sm', piece.found === current ? 'bg-accent text-on-primary' : 'bg-accent-soft text-ink', piece.found !== current && tone)}>
              {piece.text}
            </mark>
          )
        })}
        {row.cut && <span className="text-ink-muted"> …(잘림)</span>}
      </span>
    </div>
  )
})

/** 1분에 여는 수를 넘겨 기다린다는 것과 남은 시간 */
function Waiting({ until }: { until: number }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return <Note title="잠깐 기다리는 중이에요" detail={`${Math.max(1, Math.ceil((until - Date.now()) / 1000))}초 뒤에 열어요`} />
}

function Note({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-8 text-center">
      <p className="text-body font-semibold break-keep">{title}</p>
      {detail && <p className="text-small break-all whitespace-pre-wrap text-ink-muted select-text">{detail}</p>}
      {children}
    </div>
  )
}

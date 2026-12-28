import { ArrowUp, ChevronDown, ChevronRight, File, FileSymlink, FileX, Folder, FolderOpen, FolderSymlink, Lock, RefreshCw } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { FileEntry, Server } from '../../../shared/models'
import { NOISY_SHELL } from '../../../shared/rules/fileMessage'
import { revealed } from '../../../shared/rules/text'
import { features } from '../api'
import { Button } from '../components/ui/Button'
import { cx } from '../components/ui/cx'
import { EmptyState } from '../components/ui/EmptyState'
import { inputClass } from '../components/ui/Field'
import { IconButton } from '../components/ui/IconButton'
import { isComposing } from '../components/ui/ime'
import { Skeleton } from '../components/ui/Skeleton'
import { Tip } from '../components/ui/Tip'
import { spinDelayMs, spinMinMs, treeOverscanRows, treeRowPx } from '../config/layout'
import { AdminAction } from '../features/sudo/AdminAction'
import { useReturnFocus } from '../lib/focus'
import { useHeld } from '../lib/held'
import { statusOf } from '../lib/status'
import { fileTabsMax } from '../../../shared/config/limits'
import { useData } from '../stores/data'
import { notify } from '../stores/notices'
import { openFile, tabsOf, useUi } from '../stores/ui'
import { compareNames } from '../lib/fileOrder'
import { clearReveal, goToPath, goUp, openTree, refreshTree, retryTree, selectPath, toggleFolder, useFiles, type Tree } from '../stores/files'

const blocked = {
  unreachable: { icon: <FolderOpen />, text: '서버가 응답하지 않아서 파일을 볼 수 없어요' },
  'auth-failed': { icon: <Lock />, text: '로그인하지 못해서 파일을 볼 수 없어요' },
  'tailscale-off': { icon: <FolderOpen />, text: 'Tailscale이 꺼져서 파일을 볼 수 없어요' },
  'key-changed': { icon: <Lock />, text: '호스트 키가 달라서 연결을 막아 파일을 볼 수 없어요' },
  'key-blocked': { icon: <Lock />, text: '호스트 키 때문에 연결을 막아 파일을 볼 수 없어요' },
  unknown: { icon: <FolderOpen />, text: '파일 보기는 아직 할 수 없어요' },
  waiting: { icon: <FolderOpen />, text: '서버에 연결되면 파일을 볼 수 있어요' }
}

const reason = ({ icon, text }: (typeof blocked)['unknown']) => ({ icon, title: text })

export function FilePanel({ server, width }: { server: Server; width: number }) {
  const status = useData((s) => statusOf(s.statuses, server.id))
  // 지문이 달라진 것이 아니라 취소한 키나 깨진 지문일 수 있다
  const otherKeyBlock = useData((s) => {
    const full = s.statuses[server.id]
    return full?.kind === 'key-changed' && full.reason !== 'changed-app' && full.reason !== 'changed-known'
  })
  const tree = useFiles((s) => s.trees[server.id])
  const failed = useFiles((s) => s.failed[server.id])
  const connected = status === 'connected'
  const busy = useFiles((s) => Boolean(s.busy[server.id]?.refresh || s.busy[server.id]?.go))
  const spinning = useHeld(busy, spinDelayMs, spinMinMs)
  const panel = useReturnFocus<HTMLElement>()

  // 이 패널이 펴져 있을 때만 있으므로, 접혀 있으면 연결하지 않는다
  const empty = tree === undefined
  useEffect(() => {
    if (connected && features.files) void openTree(server.id)
  }, [server.id, connected, empty])

  const rootFolder = tree?.folders[tree.root]
  const rootError = rootFolder && !rootFolder.entries ? rootFolder.error : undefined

  return (
    <aside ref={panel} aria-label="파일" style={{ width }} className="flex flex-none flex-col border-l border-line bg-surface">
      <div className="flex h-tab-height flex-none items-center gap-2 border-b border-line pr-1.5 pl-3.5">
        <h2 className="min-w-0 flex-1 truncate text-body" title={`파일 · ${server.name}`}>
          <span className="text-body-strong">파일</span>
          <span className="text-ink-muted"> · {server.name}</span>
        </h2>
        {connected && features.files && (
          <IconButton
            size="sm"
            label="새로고침"
            icon={<RefreshCw className={spinning ? 'motion-safe:animate-spin motion-reduce:opacity-40' : undefined} />}
            aria-busy={spinning || undefined}
            onClick={() => refreshTree(server.id)}
          />
        )}
      </div>
      {!features.files || (status !== 'connected' && status !== 'checking') ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            {...reason(
              blocked[
                features.files && (status === 'unreachable' || status === 'auth-failed' || status === 'tailscale-off' || status === 'key-changed')
                  ? status === 'key-changed' && otherKeyBlock
                    ? 'key-blocked'
                    : status
                  : features.files
                    ? 'waiting'
                    : 'unknown'
              ]
            )}
          />
        </div>
      ) : (
        <>
          <PathInput key={`path:${server.id}`} serverId={server.id} root={tree?.root ?? ''} disabled={!connected || !tree} admin={rootFolder?.admin} />
          {!tree && failed ? (
            <Failure text={failed} retry={() => retryTree(server.id)} />
          ) : tree && rootError ? (
            <Failure text={rootError} code={rootFolder?.code} serverId={server.id} path={tree!.root} retry={() => refreshTree(server.id)} />
          ) : tree ? (
            <FileTree key={`tree:${server.id}`} serverId={server.id} tree={tree} />
          ) : (
            <Ghost />
          )}
        </>
      )}
    </aside>
  )
}

/** 칸에 들어 있는 글의 끝(지금 폴더)이 보이게 굴린다. 글의 방향을 뒤집으면 /의 자리가 틀어진다 */
const showTail = (input: HTMLInputElement | null): void => {
  if (input && input !== document.activeElement) input.scrollLeft = input.scrollWidth
}

function PathInput({ serverId, root, disabled, admin }: { serverId: string; root: string; disabled: boolean; admin?: boolean }) {
  const [value, setValue] = useState(root)
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => showTail(input.current), [value])
  useEffect(() => {
    // 패널의 폭이 바뀌어도 끝이 보이게
    const observer = new ResizeObserver(() => showTail(input.current))
    observer.observe(input.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    setValue(root)
    setError(null)
  }, [root])

  return (
    <div className="flex-none border-b border-line p-3">
      <div className="flex items-center gap-1.5">
        <IconButton
          label="위 폴더로"
          icon={<ArrowUp />}
          disabled={disabled || root === '/'}
          onClick={() => void goUp(serverId).then(setError)}
        />
        <input
          ref={input}
          type="text"
          aria-label="경로"
          title={revealed(root)}
          // 브라우저가 포커스를 잃은 칸을 앞으로 되돌린 뒤에 다시 굴린다
          onBlur={(event) => {
            const box = event.currentTarget
            requestAnimationFrame(() => showTail(box))
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id : undefined}
          spellCheck={false}
          disabled={disabled}
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
          onKeyDown={(event) => {
            if (isComposing(event.nativeEvent)) return
            if (event.key === 'Escape') {
              setValue(root)
              setError(null)
            }
            if (event.key === 'Enter') {
              void goToPath(serverId, value).then((message) => {
                setError(message)
                if (!message) setValue(useFiles.getState().trees[serverId]?.root ?? value)
              })
            }
          }}
          className={cx(inputClass, 'min-w-0 flex-1 text-code')}
        />
        {admin && (
          <Tip text="관리자 권한으로 보고 있어요" side="left">
            <span tabIndex={0} aria-label="관리자 권한" className="flex flex-none text-ink-muted">
              <Lock className="size-3.5" />
            </span>
          </Tip>
        )}
      </div>
      {error && (
        <p id={id} role="alert" className="mt-1.5 text-small text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

function Failure({ text, retry, serverId, path = '/', code }: { text: string; retry: () => void; serverId?: string; path?: string; code?: string }) {
  return (
    <div role="alert" title={text === NOISY_SHELL.message ? NOISY_SHELL.hint : undefined} className="flex flex-1 items-center justify-center">
      <EmptyState
        icon={<FolderOpen />}
        title={text}
        action={
          serverId && (code === 'need-admin' || code === 'mac-protected') ? (
            <AdminAction serverId={serverId} path={path} code={code} />
          ) : (
            <Button size="sm" onClick={retry}>
              다시 시도
            </Button>
          )
        }
      />
    </div>
  )
}

type Row =
  | { type: 'entry'; entry: FileEntry; level: number; open: boolean; parent: string; position: number; of: number }
  | { type: 'loading' | 'note' | 'error'; key: string; level: number; text?: string; code?: string }

/** 펼칠 수 있는 것. 폴더와 폴더를 가리키는 링크 */
const isFolder = (entry: FileEntry): boolean => entry.kind === 'dir' || entry.linkTo === 'dir'

/** 열 수 없는 까닭 */
function closed(entry: FileEntry): string | undefined {
  if (entry.unopenable) return '이름이 UTF-8이 아니라 열 수 없어요'
  return entry.kind === 'other' || entry.linkTo === 'other' ? '열 수 없는 종류의 파일이에요' : undefined
}

const sortedLists = new WeakMap<FileEntry[], FileEntry[]>()
/** 폴더 먼저, 이름순. 같은 목록은 한 번만 정렬한다 */
function sorted(entries: FileEntry[]): FileEntry[] {
  let done = sortedLists.get(entries)
  if (!done) {
    done = [...entries].sort((a, b) => Number(!isFolder(a)) - Number(!isFolder(b)) || compareNames(a.name, b.name))
    sortedLists.set(entries, done)
  }
  return done
}

/** 보이는 줄을 위에서부터 rows에 담는다 */
function flatten(tree: Tree, showHidden: boolean, rows: Row[] = [], path = tree.root, level = 1): Row[] {
  const folder = tree.folders[path]
  if (folder?.error) rows.push({ type: 'error', key: `error:${path}`, level, text: folder.error, code: folder.code })
  if (!folder?.entries) {
    if (!folder?.error) rows.push({ type: 'loading', key: `loading:${path}`, level })
    return rows
  }
  const entries = sorted(folder.entries).filter((e) => showHidden || !e.name.startsWith('.'))
  if (entries.length === 0) rows.push({ type: 'note', key: `empty:${path}`, level, text: '빈 폴더예요' })
  entries.forEach((entry, i) => {
    const open = isFolder(entry) && !entry.unopenable && Boolean(tree.expanded[entry.path])
    rows.push({ type: 'entry', entry, level, open, parent: path, position: i + 1, of: entries.length })
    if (open) flatten(tree, showHidden, rows, entry.path, level + 1)
  })
  if (folder.truncated) {
    rows.push({ type: 'note', key: `more:${path}`, level, text: `너무 많아서 ${folder.entries.length.toLocaleString('ko-KR')}개만 보여요` })
  }
  return rows
}

/** 단계마다 들여쓰기 */
const indent = (level: number): number => 8 + (level - 1) * 16

/** 서버와 위치마다 굴린 자리를 기억한다 */
const scrolls = new Map<string, number>()

function lookOf(entry: FileEntry, open: boolean): { icon: ReactNode; folder: boolean; note?: string } {
  if (entry.kind === 'link') {
    if (entry.linkTo === 'broken') return { icon: <FileX />, folder: false, note: '끊긴 링크' }
    return { icon: entry.linkTo === 'dir' ? <FolderSymlink /> : <FileSymlink />, folder: entry.linkTo === 'dir', note: '링크' }
  }
  if (entry.kind === 'dir') return { icon: open ? <FolderOpen /> : <Folder />, folder: true }
  return { icon: <File />, folder: false }
}

/** 줄 높이가 같아서 보이는 줄만 그린다 */
function FileTree({ serverId, tree }: { serverId: string; tree: Tree }) {
  const showHidden = useData((s) => s.settings?.files.showHidden ?? true)
  const { root, folders, expanded } = tree
  /** 탭으로 열어 둔 파일 */
  const openPaths = useUi((s) => tabsOf(s.tabs, serverId).tabs.map((t) => (t.kind === 'file' ? t.path : '')).join('\0'))
  const opened = useMemo(() => new Set(openPaths.split('\0')), [openPaths])
  const editPaths = useUi((s) => tabsOf(s.tabs, serverId).tabs.map((t) => (t.kind === 'file' && t.dirty ? t.path : '')).join('\0'))
  const edited = useMemo(() => new Set(editPaths.split('\0')), [editPaths])
  const viewing = useUi((s) => {
    const { tabs, activeId } = tabsOf(s.tabs, serverId)
    const tab = tabs.find((t) => t.id === activeId)
    return tab?.kind === 'file' ? tab.path : undefined
  })
  const rows = useMemo(() => flatten(tree, showHidden), [root, folders, expanded, showHidden])
  const entries = useMemo(() => rows.flatMap((row, index) => (row.type === 'entry' ? [{ row, index }] : [])), [rows])
  const [focused, setFocused] = useState<string | null>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  const box = useRef<HTMLDivElement>(null)
  /** 아직 안 그린 줄로 옮길 때, 그린 뒤에 포커스를 준다 */
  const wanted = useRef<number | null>(null)
  // Tab으로 들어올 자리는 하나: 마지막으로 있던 항목, 없으면 고른 항목이나 첫 항목
  const current =
    entries.find((e) => e.row.entry.path === focused) ?? entries.find((e) => e.row.entry.path === tree.selected) ?? entries[0]

  useLayoutEffect(() => {
    const element = box.current!
    const measure = (): void => setView({ top: element.scrollTop, height: element.clientHeight })
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const place = `${serverId}\0${root}`
  useLayoutEffect(() => {
    const element = box.current!
    element.scrollTop = scrolls.get(place) ?? 0
    setView({ top: element.scrollTop, height: element.clientHeight })
  }, [place])

  // 위로 왔거나 되살렸을 때 고른 줄이 보이게. 위의 줄이 다 온 뒤에 자리를 잰다
  useLayoutEffect(() => {
    const element = box.current!
    if (!tree.reveal || rows.some((row) => row.type === 'loading')) return
    const index = rows.findIndex((row) => row.type === 'entry' && row.entry.path === tree.reveal)
    const top = index * treeRowPx
    if (index >= 0 && (top < element.scrollTop || top + treeRowPx > element.scrollTop + element.clientHeight)) {
      element.scrollTop = Math.max(0, top - element.clientHeight / 2)
      setView({ top: element.scrollTop, height: element.clientHeight })
    }
    clearReveal(serverId)
  }, [rows, tree.reveal])

  useLayoutEffect(() => {
    if (wanted.current === null) return
    const row = box.current?.querySelector<HTMLElement>(`[data-row="${wanted.current}"]`)
    if (!row) return
    wanted.current = null
    row.focus({ preventScroll: true })
  })

  const focus = (target: { row: Row; index: number } | undefined): void => {
    const element = box.current
    if (!target || target.row.type !== 'entry' || !element) return
    const top = target.index * treeRowPx
    if (top < element.scrollTop) element.scrollTop = top
    else if (top + treeRowPx > element.scrollTop + element.clientHeight) element.scrollTop = top + treeRowPx * 1.5 - element.clientHeight
    wanted.current = target.index
    setFocused(target.row.entry.path)
    setView({ top: element.scrollTop, height: element.clientHeight })
  }

  // 그리기 전의 화면에서 본다. 포커스가 있던 줄이 새 목록에 없으면 지운 뒤에는 알 수 없다
  const held = box.current?.contains(document.activeElement) ?? false
  /** 포커스가 있던 항목의 차례 */
  const spot = useRef(0)
  useLayoutEffect(() => {
    if (focused === null) return
    const order = entries.findIndex((e) => e.row.entry.path === focused)
    if (order >= 0) spot.current = order
    else if (held) focus(entries[Math.min(spot.current, entries.length - 1)])
  }, [entries, focused])

  /** 한 화면에 들어가는 줄 수에서 하나 뺀 만큼 */
  const page = (): number => Math.max(1, Math.floor((box.current?.clientHeight ?? 0) / treeRowPx) - 1)

  const activate = (entry: FileEntry): void => {
    if (closed(entry)) return
    selectPath(serverId, entry.path)
    if (isFolder(entry)) toggleFolder(serverId, entry.path)
  }

  /** 더블클릭이나 Enter. 끊긴 링크도 열어 보면 까닭이 나온다 */
  const openEntry = (entry: FileEntry): void => {
    if (closed(entry) || isFolder(entry)) return
    if (!openFile(serverId, entry.path)) notify({ tag: 'file-tabs-full', tone: 'warning', title: `파일 탭은 서버마다 ${fileTabsMax}개까지 열 수 있어요` })
  }

  const first = Math.max(0, Math.floor(view.top / treeRowPx) - treeOverscanRows)
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / treeRowPx) + treeOverscanRows)
  const drawn = Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i)
  // Tab의 자리와 포커스가 있는 줄은 굴려서 벗어나도 남긴다
  if (current && (current.index < first || current.index >= last)) {
    if (current.index < first) drawn.unshift(current.index)
    else drawn.push(current.index)
  }

  const line = (index: number): ReactNode => {
    const row = rows[index]!
    const at = { position: 'absolute', top: index * treeRowPx, left: 0, right: 0, height: treeRowPx } as const
    if (row.type === 'loading') {
      return (
        <div key={row.key} style={at}>
          <GhostRow level={row.level} />
        </div>
      )
    }
    if (row.type === 'error' && (row.code === 'need-admin' || row.code === 'mac-protected')) {
      return (
        <div key={row.key} style={{ ...at, paddingLeft: indent(row.level) + 20 }} className="flex items-center gap-1.5 pr-2">
          <span title={row.text} className="min-w-0 truncate text-small text-ink-muted">
            {row.text}
          </span>
          <AdminAction serverId={serverId} path={row.key.slice('error:'.length)} code={row.code} inline />
        </div>
      )
    }
    if (row.type !== 'entry') {
      return (
        <p
          key={row.key}
          title={row.text === NOISY_SHELL.message ? NOISY_SHELL.hint : row.text}
          className={cx('truncate pr-2 text-small leading-[28px]', row.type === 'error' ? 'text-danger' : 'text-ink-muted')}
          style={{ ...at, paddingLeft: indent(row.level) + 20 }}
        >
          {row.text}
        </p>
      )
    }
    const { entry, level, open, parent } = row
    const expandable = isFolder(entry) && !entry.unopenable
    const { icon, folder, note } = lookOf(entry, open)
    const name = revealed(entry.name)
    const why = closed(entry)
    const order = entries.findIndex((e) => e.index === index)
    const hint = !isFolder(entry) && !why ? '더블클릭하면 열려요' : undefined

    return (
      <div
        key={entry.path}
        role="treeitem"
        data-row={index}
        data-path={entry.path}
        aria-level={level}
        aria-posinset={row.position}
        aria-setsize={row.of}
        aria-expanded={expandable ? open : undefined}
        aria-selected={tree.selected === entry.path}
        aria-disabled={why !== undefined}
        tabIndex={current?.index === index ? 0 : -1}
        onFocus={() => setFocused(entry.path)}
        onClick={() => activate(entry)}
        onDoubleClick={() => openEntry(entry)}
        onKeyDown={(event) => {
          const keys: Record<string, () => void> = {
            ArrowDown: () => focus(entries[order + 1]),
            ArrowUp: () => focus(entries[order - 1]),
            Home: () => focus(entries[0]),
            End: () => focus(entries.at(-1)),
            PageUp: () => focus(entries[Math.max(0, order - page())]),
            PageDown: () => focus(entries[Math.min(entries.length - 1, order + page())]),
            ArrowRight: () => {
              if (expandable && !open) toggleFolder(serverId, entry.path)
              else if (expandable) focus(entries[order + 1])
            },
            ArrowLeft: () => {
              if (expandable && open) toggleFolder(serverId, entry.path)
              else focus(entries.find((e) => e.row.entry.path === parent))
            },
            Enter: () => (isFolder(entry) || why ? activate(entry) : (selectPath(serverId, entry.path), openEntry(entry))),
            ' ': () => activate(entry)
          }
          const action = keys[event.key]
          if (!action) return
          event.preventDefault()
          action()
        }}
        style={{ ...at, paddingLeft: indent(level) }}
        title={[name, why ?? note, hint].filter(Boolean).join(' · ')}
        className={cx(
          'flex cursor-pointer items-center gap-1.5 rounded-sm pr-2 -outline-offset-2 select-none hover:bg-surface-hover aria-disabled:cursor-default aria-disabled:opacity-50 aria-selected:bg-surface-selected',
          (entry.name.startsWith('.') || entry.linkTo === 'broken') && 'text-ink-muted',
          viewing === entry.path && 'bg-accent-soft shadow-[inset_0_0_0_1px_var(--id-accent)]'
        )}
      >
        <span className="flex w-3 flex-none text-ink-muted [&_svg]:size-3">{expandable && (open ? <ChevronDown /> : <ChevronRight />)}</span>
        <span aria-hidden="true" className={cx('flex flex-none [&_svg]:size-3.5', folder ? 'text-accent' : 'text-ink-muted')}>
          {icon}
        </span>
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{name}</span>
        {folders[entry.path]?.admin && (
          <span title="관리자 권한으로 보고 있어요" className="flex flex-none text-ink-muted">
            <Lock aria-hidden="true" className="size-3" />
            <span className="sr-only">, 관리자 권한으로 보고 있어요</span>
          </span>
        )}
        {note && <span className="sr-only">, {note}</span>}
        {hint && <span className="sr-only">, {hint}</span>}
        {opened.has(entry.path) && <span className="ml-auto flex-none pl-1 text-caption text-accent-ink">{edited.has(entry.path) ? '편집 중' : '열림'}</span>}
      </div>
    )
  }

  return (
    <div
      ref={box}
      role="tree"
      aria-label="파일 트리"
      className="min-h-0 flex-1 overflow-auto px-1.5 py-2"
      onScroll={(event) => {
        const { scrollTop, clientHeight } = event.currentTarget
        scrolls.set(place, scrollTop)
        setView({ top: scrollTop, height: clientHeight })
      }}
    >
      <div role="none" className="relative" style={{ height: rows.length * treeRowPx }}>
        {drawn.map(line)}
      </div>
    </div>
  )
}

const widths = ['w-20', 'w-30', 'w-24', 'w-40', 'w-28', 'w-16', 'w-26']

function GhostRow({ level, width = 'w-24' }: { level: number; width?: string }): ReactNode {
  return (
    <div className="flex h-control-sm items-center gap-2 pr-2" style={{ paddingLeft: indent(level) + 18 }}>
      <Skeleton className="size-3.5 flex-none" />
      <Skeleton className={cx('h-2.5', width)} />
    </div>
  )
}

function Ghost() {
  return (
    <div aria-busy="true" aria-label="불러오는 중" className="px-1.5 py-2">
      {widths.map((width, i) => (
        <GhostRow key={width} width={width} level={i > 0 && i < 4 ? 2 : 1} />
      ))}
    </div>
  )
}

import { ChevronDown, ChevronRight, File, Folder, FolderOpen, Lock, RefreshCw } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { FileEntry, Server } from '../../../shared/models'
import { features } from '../api'
import { cx } from '../components/ui/cx'
import { EmptyState } from '../components/ui/EmptyState'
import { inputClass } from '../components/ui/Field'
import { IconButton } from '../components/ui/IconButton'
import { isComposing } from '../components/ui/ime'
import { Skeleton } from '../components/ui/Skeleton'
import { useReturnFocus } from '../lib/focus'
import { statusOf } from '../lib/status'
import { useData } from '../stores/data'
import { goToPath, openTree, refreshTree, selectPath, toggleFolder, useFiles, type Tree } from '../stores/files'

const blocked = {
  unreachable: { icon: <FolderOpen />, text: '서버가 응답하지 않아서 파일을 볼 수 없어요' },
  'auth-failed': { icon: <Lock />, text: '로그인하지 못해서 파일을 볼 수 없어요' },
  'tailscale-off': { icon: <FolderOpen />, text: 'Tailscale이 꺼져서 파일을 볼 수 없어요' },
  'key-changed': { icon: <Lock />, text: '호스트 키가 달라서 연결을 막아 파일을 볼 수 없어요' },
  'key-blocked': { icon: <Lock />, text: '호스트 키 때문에 연결을 막아 파일을 볼 수 없어요' },
  unknown: { icon: <FolderOpen />, text: '파일 보기는 아직 할 수 없어요' }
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
  const connected = status === 'connected'
  const panel = useReturnFocus<HTMLElement>()

  useEffect(() => {
    if (connected && features.files) void openTree(server.id)
  }, [server.id, connected])

  return (
    <aside ref={panel} aria-label="파일" style={{ width }} className="flex flex-none flex-col border-l border-line bg-surface">
      <div className="flex h-tab-height flex-none items-center gap-2 border-b border-line pr-1.5 pl-3.5">
        <h2 className="min-w-0 flex-1 truncate text-body" title={`파일 · ${server.name}`}>
          <span className="text-body-strong">파일</span>
          <span className="text-ink-muted"> · {server.name}</span>
        </h2>
        {connected && features.files && <IconButton size="sm" label="새로고침" icon={<RefreshCw />} onClick={() => refreshTree(server.id)} />}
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
                  : 'unknown'
              ]
            )}
          />
        </div>
      ) : (
        <>
          <PathInput key={`path:${server.id}`} serverId={server.id} root={tree?.root ?? ''} disabled={!connected} />
          {tree && connected ? <FileTree key={`tree:${server.id}`} serverId={server.id} tree={tree} /> : <Ghost />}
        </>
      )}
    </aside>
  )
}

function PathInput({ serverId, root, disabled }: { serverId: string; root: string; disabled: boolean }) {
  const [value, setValue] = useState(root)
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  useEffect(() => {
    setValue(root)
    setError(null)
  }, [root])

  return (
    <div className="flex-none border-b border-line p-3">
      <input
        type="text"
        aria-label="경로"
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
        className={cx(inputClass, 'w-full text-code')}
      />
      {error && (
        <p id={id} role="alert" className="mt-1.5 text-small text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

type Row =
  | { type: 'entry'; entry: FileEntry; level: number; open: boolean; parent: string }
  | { type: 'loading' | 'empty' | 'error'; key: string; level: number; text?: string }

const byKindAndName = (a: FileEntry, b: FileEntry): number =>
  Number(a.kind !== 'dir') - Number(b.kind !== 'dir') || a.name.localeCompare(b.name)

function flatten(tree: Tree, showHidden: boolean, path = tree.root, level = 1): Row[] {
  const folder = tree.folders[path]
  if (!folder?.entries) {
    return folder?.error
      ? [{ type: 'error', key: `${path}:error`, level, text: folder.error }]
      : [{ type: 'loading', key: `${path}:loading`, level }]
  }
  const entries = folder.entries.filter((e) => showHidden || !e.name.startsWith('.')).sort(byKindAndName)
  if (entries.length === 0) return [{ type: 'empty', key: `${path}:empty`, level, text: '빈 폴더예요' }]
  return entries.flatMap((entry): Row[] => {
    const open = entry.kind === 'dir' && Boolean(tree.expanded[entry.path])
    const row: Row = { type: 'entry', entry, level, open, parent: path }
    return open ? [row, ...flatten(tree, showHidden, entry.path, level + 1)] : [row]
  })
}

/** 단계마다 들여쓰기 */
const indent = (level: number): number => 8 + (level - 1) * 16

function FileTree({ serverId, tree }: { serverId: string; tree: Tree }) {
  const showHidden = useData((s) => s.settings?.files.showHidden ?? true)
  const rows = flatten(tree, showHidden)
  const entries = rows.filter((r) => r.type === 'entry')
  const [focused, setFocused] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // Tab으로 들어올 자리는 하나: 마지막으로 있던 항목, 없으면 고른 항목이나 첫 항목
  const current =
    entries.find((r) => r.entry.path === focused)?.entry.path ??
    entries.find((r) => r.entry.path === tree.selected)?.entry.path ??
    entries[0]?.entry.path

  const focus = (path: string | undefined): void => {
    if (!path) return
    box.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus()
  }

  const activate = (entry: FileEntry): void => {
    selectPath(serverId, entry.path)
    if (entry.kind === 'dir') toggleFolder(serverId, entry.path)
  }

  return (
    <div ref={box} role="tree" aria-label="파일 트리" className="min-h-0 flex-1 overflow-auto px-1.5 py-2">
      {rows.map((row) => {
        if (row.type === 'loading') return <GhostRow key={row.key} level={row.level} />
        if (row.type !== 'entry') {
          return (
            <p key={row.key} className={cx('py-1 text-small', row.type === 'error' ? 'text-danger' : 'text-ink-muted')} style={{ paddingLeft: indent(row.level) + 20 }}>
              {row.text}
            </p>
          )
        }
        const { entry, level, open, parent } = row
        const dir = entry.kind === 'dir'
        const index = entries.indexOf(row)
        return (
          <div
            key={entry.path}
            role="treeitem"
            data-path={entry.path}
            aria-level={level}
            aria-expanded={dir ? open : undefined}
            aria-selected={tree.selected === entry.path}
            tabIndex={current === entry.path ? 0 : -1}
            onFocus={() => setFocused(entry.path)}
            onClick={() => activate(entry)}
            onKeyDown={(event) => {
              const keys: Record<string, () => void> = {
                ArrowDown: () => focus(entries[index + 1]?.entry.path),
                ArrowUp: () => focus(entries[index - 1]?.entry.path),
                Home: () => focus(entries[0]?.entry.path),
                End: () => focus(entries.at(-1)?.entry.path),
                ArrowRight: () => {
                  if (dir && !open) toggleFolder(serverId, entry.path)
                  else if (dir) focus(entries[index + 1]?.entry.path)
                },
                ArrowLeft: () => {
                  if (dir && open) toggleFolder(serverId, entry.path)
                  else focus(parent)
                },
                Enter: () => activate(entry),
                ' ': () => activate(entry)
              }
              const action = keys[event.key]
              if (!action) return
              event.preventDefault()
              action()
            }}
            style={{ paddingLeft: indent(level) }}
            title={entry.name}
            className={cx(
              'flex h-control-sm cursor-pointer items-center gap-1.5 rounded-sm pr-2 -outline-offset-2 select-none hover:bg-surface-hover aria-selected:bg-surface-selected',
              entry.name.startsWith('.') && 'text-ink-muted'
            )}
          >
            <span className="flex w-3 flex-none text-ink-muted [&_svg]:size-3">
              {dir && (open ? <ChevronDown /> : <ChevronRight />)}
            </span>
            <span className={cx('flex flex-none [&_svg]:size-3.5', dir ? 'text-accent' : 'text-ink-muted')}>
              {dir ? <Folder /> : <File />}
            </span>
            <span className="min-w-0 truncate">{entry.name}</span>
          </div>
        )
      })}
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

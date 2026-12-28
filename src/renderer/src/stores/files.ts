// 파일 트리의 서버별 상태. 위치, 펼친 폴더, 고른 파일을 기억한다. 앱을 껐다 켜면 그 서버를 볼 때 다시 읽는다.
// 실패한 것은 사용자가 [다시 시도]·[새로고침]이나 폴더를 누를 때만 다시 읽는다
import { create } from 'zustand'
import type { FileEntry, FileList, Server } from '../../../shared/models'
import type { TreeLayout } from '../../../shared/models/screen'
import { treeExpandedMax } from '../../../shared/config/limits'
import { joinPath, normalizePath } from '../../../shared/rules/path'
import { api } from '../api'
import { treeRestoreParallel } from '../config/layout'
import { askOpen, onUnlocked } from '../features/sudo/ask'
import { useData } from './data'

export interface Folder {
  entries?: FileEntry[]
  truncated?: boolean
  error?: string
  /** 실패의 종류 */
  code?: string
  loading: boolean
  /** 관리자 권한으로 읽었다 */
  admin?: true
}

export interface Tree {
  home: string
  root: string
  expanded: Record<string, boolean>
  selected: string | null
  /** 여러 개를 골랐을 때. 없으면 selected 하나 */
  picked?: string[]
  /** Shift로 고를 때의 시작 */
  anchor?: string
  folders: Record<string, Folder>
  /** 보이게 굴려야 하는 줄 */
  reveal?: string | null
  /** 지난번 모양을 되살려 읽는 중 */
  restoring?: boolean
}

interface Files {
  trees: Record<string, Tree>
  /** 로그인 폴더를 알아내지 못한 까닭 */
  failed: Record<string, string>
  /** 서버마다 돌고 있는 새로고침과 가고 있는 경로 */
  busy: Record<string, { refresh?: boolean; go?: string }>
  /** 지난번에 보던 모양. 그 서버를 처음 볼 때 쓴다 */
  saved: Record<string, TreeLayout>
}

export const useFiles = create<Files>()(() => ({ trees: {}, failed: {}, busy: {}, saved: {} }))

/** 마지막으로 물은 것의 번호. 늦게 온 옛 답을 버린다 */
const latest = new Map<string, number>()
let asked = 0
function ticket(key: string): () => boolean {
  const mine = ++asked
  latest.set(key, mine)
  return () => latest.get(key) === mine
}
const folderKey = (serverId: string, path: string): string => `${serverId}\0${path}`

/** 그사이 지워진 서버의 상태는 다시 만들지 않는다 */
function change(serverId: string, update: (tree: Tree) => Partial<Tree>): void {
  useFiles.setState((s) => {
    const tree = s.trees[serverId]
    return tree ? { trees: { ...s.trees, [serverId]: { ...tree, ...update(tree) } } } : {}
  })
}

const setBusy = (serverId: string, busy: Files['busy'][string]): void =>
  useFiles.setState((s) => ({ busy: { ...s.busy, [serverId]: { ...s.busy[serverId], ...busy } } }))

const setFolder = (serverId: string, path: string, folder: (old?: Folder) => Folder): void =>
  change(serverId, (t) => ({ folders: { ...t.folders, [path]: folder(t.folders[path]) } }))

const openable = (entry: FileEntry): boolean => !entry.unopenable && (entry.kind === 'dir' || (entry.kind === 'link' && entry.linkTo === 'dir'))

/** 다시 읽은 목록에서 사라진 폴더는 펼침과 읽어 둔 것에서 뺀다 */
function listed(tree: Tree, list: FileList): Partial<Tree> {
  const folders = { ...tree.folders, [list.path]: { entries: list.entries, truncated: list.truncated, loading: false, ...(list.admin && { admin: true as const }) } }
  // 다 담지 못한 목록에 없다고 사라진 것은 아니다
  if (list.truncated) return { folders }
  const still = new Set(list.entries.filter(openable).map((e) => e.path))
  const prefix = list.path === '/' ? '/' : `${list.path}/`
  const gone = (path: string): boolean => {
    if (path === tree.root || !path.startsWith(prefix) || path === list.path) return false
    const child = prefix + path.slice(prefix.length).split('/')[0]
    return !still.has(child)
  }
  const expanded = { ...tree.expanded }
  for (const path of Object.keys(expanded)) if (gone(path)) delete expanded[path]
  for (const path of Object.keys(folders)) if (gone(path)) delete folders[path]
  return { folders, expanded }
}

const DENIED: readonly string[] = ['permission', 'need-admin', 'mac-protected', 'admin-denied', 'no-admin', 'sudo-unusable']

/** 다시 읽을 때는 이전 값을 둔 채 바꾼다 */
export async function readFolder(serverId: string, path: string): Promise<void> {
  const mine = ticket(folderKey(serverId, path))
  setFolder(serverId, path, (old) => ({ ...old, error: undefined, loading: true }))
  const result = await api.files.list(serverId, path)
  if (!mine()) return
  // 그사이 사라져서 빠진 폴더의 답은 버린다
  if (!useFiles.getState().trees[serverId]?.folders[path]) return
  if (!result.ok) {
    // 권한이 거절되면 앞서 본 목록과 관리자 표시를 남기지 않는다
    const denied = DENIED.includes(result.code)
    return setFolder(serverId, path, (old) => ({ ...(!denied && old), error: result.message, code: result.code, loading: false }))
  }
  change(serverId, (t) => listed(t, { ...result.value, path }))
}

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'

/** 루트와 펼쳐서 보이는 폴더들 */
function shownFolders(tree: Tree): string[] {
  const visible = (path: string): boolean => {
    for (let at = path; at !== tree.root; at = parentOf(at)) {
      if (!tree.expanded[at] || at === '/') return false
    }
    return true
  }
  return [tree.root, ...Object.keys(tree.expanded).filter((p) => p !== tree.root && visible(p))]
}

/** 그 폴더만의 일이 아닌 실패(끊김 등). 남은 것을 읽으면 그때마다 새로 로그인한다 */
const isFatal = (folder?: Folder): boolean => folder?.error !== undefined && !['not-found', 'not-dir', ...DENIED].includes(folder.code ?? '')

/** 읽지 않고 남긴 폴더에도 같은 까닭을 적는다. 화면이 스스로 다시 읽지 않게 */
function giveUp(serverId: string, cause: Folder): void {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  for (const path of shownFolders(tree)) {
    const folder = tree.folders[path]
    if (folder?.entries || folder?.loading || folder?.error) continue
    setFolder(serverId, path, (old) => ({ ...old, loading: false, error: cause.error, code: cause.code }))
  }
}

/** 몇 개씩 읽고, 끊기면 그만둔다 */
async function readMany(serverId: string, paths: string[]): Promise<void> {
  const queue = [...paths]
  let cause: Folder | undefined
  const worker = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined && !cause; path = queue.shift()) {
      // 그사이 트리가 새로 만들어졌으면 그만둔다
      if (!useFiles.getState().trees[serverId]) return
      setFolder(serverId, path, (old) => ({ ...old, loading: true }))
      await readFolder(serverId, path)
      const folder = useFiles.getState().trees[serverId]?.folders[path]
      if (isFatal(folder)) cause = folder
    }
  }
  await Promise.all(Array.from({ length: Math.min(treeRestoreParallel, paths.length) }, worker))
  if (cause) giveUp(serverId, cause)
}

const opening = new Set<string>()
/** 적어 둔 위치가 없어졌으면 로그인 폴더로 */
const isGone = (folder?: Folder): boolean => folder?.code === 'not-found' || folder?.code === 'not-dir'

/**
 * 보던 위치부터 위에서 아래로, 몇 개씩 읽는다. 그사이 없어진 폴더는 말없이 뺀다
 * (부모의 목록에 없는 것은 listed()가, 그 뒤에 없어진 것은 여기서)
 */
async function reopen(serverId: string): Promise<void> {
  // 그사이 로그인 정보가 바뀌어 새로 만든 트리는 건드리지 않는다
  const tree = (): Tree | undefined => {
    const now = useFiles.getState().trees[serverId]
    return now?.restoring ? now : undefined
  }
  const read = async (path: string): Promise<Folder | undefined> => {
    setFolder(serverId, path, (old) => ({ ...old, loading: true }))
    await readFolder(serverId, path)
    return tree()?.folders[path]
  }

  let start = tree()!
  let root = await read(start.root)
  if (!tree()) return
  if (isGone(root) && start.root !== start.home) {
    const below = start.root === '/' ? '/' : `${start.root}/`
    change(serverId, (t) => ({
      root: t.home,
      expanded: Object.fromEntries(Object.entries(t.expanded).filter(([path]) => !path.startsWith(below))),
      folders: {}
    }))
    start = tree()!
    root = await read(start.root)
  }

  const queue: string[] = []
  let cause: Folder | undefined = isFatal(root) ? root : undefined
  const follow = (folder?: Folder): void => {
    for (const entry of folder?.entries ?? []) if (openable(entry) && tree()?.expanded[entry.path]) queue.push(entry.path)
  }
  follow(root)
  const running = new Set<Promise<void>>()
  while (tree() && (running.size || (queue.length && !cause))) {
    while (!cause && queue.length && running.size < treeRestoreParallel) {
      const path = queue.shift()!
      const one: Promise<void> = read(path).then((folder) => {
        running.delete(one)
        if (isFatal(folder) && !isGone(folder)) cause = folder
        if (!isGone(folder)) return follow(folder)
        change(serverId, (t) => {
          const { [path]: _open, ...expanded } = t.expanded
          const { [path]: _read, ...folders } = t.folders
          return { expanded, folders }
        })
      })
      running.add(one)
    }
    await Promise.race(running)
  }
  if (!tree()) return
  if (cause) giveUp(serverId, cause)
  change(serverId, () => ({ restoring: false }))
}

/** 처음이면 로그인 폴더에서 시작하고, 아직 못 읽은 폴더만 읽는다. 실패한 것은 두고 간다 */
export async function openTree(serverId: string): Promise<void> {
  if (useFiles.getState().failed[serverId]) return
  if (!useFiles.getState().trees[serverId]) {
    if (opening.has(serverId)) return
    opening.add(serverId)
    const mine = ticket(serverId)
    const home = await api.files.home(serverId).finally(() => opening.delete(serverId))
    if (!mine()) return
    if (!home.ok) return useFiles.setState((s) => ({ failed: { ...s.failed, [serverId]: home.message } }))
    const last = useFiles.getState().saved[serverId]
    const fresh: Tree = last
      ? { home: home.value, root: last.root, expanded: Object.fromEntries(last.expanded.map((path) => [path, true])), selected: last.selected, reveal: last.selected, restoring: true, folders: {} }
      : { home: home.value, root: home.value, expanded: {}, selected: null, folders: {} }
    useFiles.setState((s) => {
      const { [serverId]: _used, ...saved } = s.saved
      return { trees: { ...s.trees, [serverId]: fresh }, saved }
    })
    if (last) return reopen(serverId)
  }
  const tree = useFiles.getState().trees[serverId]
  if (!tree || tree.restoring) return
  await readMany(
    serverId,
    shownFolders(tree).filter((p) => {
      const folder = tree.folders[p]
      return !folder?.entries && !folder?.loading && !folder?.error
    })
  )
}

/** [다시 시도] */
export function retryTree(serverId: string): void {
  useFiles.setState((s) => {
    const { [serverId]: _gone, ...failed } = s.failed
    return { failed }
  })
  void openTree(serverId)
}

/** 보이는 폴더를 다시 읽고, 접어 둔 폴더에 읽어 둔 것은 버려서 펼 때 다시 읽는다. 도는 중에 또 누른 것은 흘린다 */
export function refreshTree(serverId: string): void {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return retryTree(serverId)
  if (useFiles.getState().busy[serverId]?.refresh) return
  const shown = shownFolders(tree)
  change(serverId, (t) => ({ folders: Object.fromEntries(Object.entries(t.folders).filter(([path]) => shown.includes(path))) }))
  setBusy(serverId, { refresh: true })
  void readMany(serverId, shown).finally(() => setBusy(serverId, { refresh: false }))
}

export function toggleFolder(serverId: string, path: string): void {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  const open = !tree.expanded[path]
  change(serverId, (t) => ({ expanded: { ...t.expanded, [path]: open } }))
  const folder = tree.folders[path]
  if (open && !folder?.loading && (!folder?.entries || folder.error)) {
    setFolder(serverId, path, (old) => ({ ...old, loading: true }))
    void readFolder(serverId, path)
  }
}

/** 그 폴더가 보이게 위를 차례로 펼치고, 아직 못 읽은 것은 읽는다 */
export async function unfoldTo(serverId: string, folder: string): Promise<void> {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  const chain: string[] = []
  for (let at = folder; at !== tree.root && at !== '/'; at = parentOf(at)) chain.unshift(at)
  change(serverId, (t) => ({ expanded: { ...t.expanded, ...Object.fromEntries(chain.map((path) => [path, true])) } }))
  for (const path of chain) if (!useFiles.getState().trees[serverId]?.folders[path]?.entries) await readFolder(serverId, path)
}

/** 그 폴더 안이 바뀌었다. 보이는 것은 이전 값을 둔 채 다시 읽고, 접어 둔 것에 읽어 둔 것은 버려서 펼 때 다시 읽는다 */
export function refreshInside(serverId: string, folder: string): void {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  const within = (path: string): boolean => path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`)
  const shown = shownFolders(tree)
  change(serverId, (t) => ({ folders: Object.fromEntries(Object.entries(t.folders).filter(([path]) => !within(path) || shown.includes(path))) }))
  void readMany(
    serverId,
    shown.filter((path) => within(path) && tree.folders[path])
  )
}

export const selectPath = (serverId: string, path: string): void => change(serverId, () => ({ selected: path, picked: undefined, anchor: path }))

/** 고른 것들. 메뉴와 단축키가 이것에 한다 */
export const pickedOf = (tree: Tree): string[] => tree.picked ?? (tree.selected ? [tree.selected] : [])

/** ⌘/Ctrl로 누른 것 */
export function togglePick(serverId: string, path: string): void {
  change(serverId, (t) => {
    const before = pickedOf(t)
    const picked = before.includes(path) ? before.filter((other) => other !== path) : [...before, path]
    return { picked, selected: picked.includes(path) ? path : (picked.at(-1) ?? null), anchor: path }
  })
}

/** Shift로 고른 범위. path는 범위의 끝(지금 있는 줄) */
export const pickRange = (serverId: string, paths: string[], path: string, anchor: string): void =>
  change(serverId, () => ({ picked: paths, selected: path, anchor }))

/** 만든 것, 바꾼 것, 붙인 것을 골라서 보이게 */
export const showPaths = (serverId: string, paths: string[]): void =>
  change(serverId, () => ({ picked: paths.length > 1 ? paths : undefined, selected: paths[0] ?? null, anchor: paths[0], reveal: paths[0] }))

/** 이름이 바뀌었다. 펼친 것, 읽어 둔 것, 고른 것을 새 경로로 옮긴다 */
export function moveTree(serverId: string, map: (path: string) => string): void {
  const before = useFiles.getState().trees[serverId]
  if (!before) return
  const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
  change(serverId, (t) => ({
    root: map(t.root),
    selected: t.selected && map(t.selected),
    picked: t.picked?.map(map),
    anchor: t.anchor && map(t.anchor),
    expanded: Object.fromEntries(Object.entries(t.expanded).map(([path, open]) => [map(path), open])),
    folders: Object.fromEntries(
      Object.entries(t.folders).map(([path, folder]) => [
        map(path),
        { ...folder, entries: folder.entries?.map((entry) => (map(entry.path) === entry.path ? entry : { ...entry, path: map(entry.path), name: nameOf(map(entry.path)) })) }
      ])
    )
  }))
  // 읽는 중이던 것은 옛 경로로 물어서 답을 버린다. 새 경로로 다시 읽는다
  for (const [path, folder] of Object.entries(before.folders)) if (map(path) !== path && folder.loading) void readFolder(serverId, map(path))
}

/** 가고 있는 경로의 답. 같은 곳을 또 청하면 같이 기다린다 */
const going = new Map<string, Promise<string | null>>()

/** 직접 입력한 경로로 간다. 안 되면 오류 글을 돌려준다 */
export async function goToPath(serverId: string, input: string): Promise<string | null> {
  const tree = useFiles.getState().trees[serverId]
  const typed = input.trim()
  if (!tree || !typed) return null
  // ~는 로그인 폴더, /로 시작하지 않으면 지금 보는 위치에서부터
  const full = typed === '~' || typed.startsWith('~/') ? tree.home + typed.slice(1) : typed
  return go(serverId, normalizePath(full.startsWith('/') ? full : joinPath(tree.root, full)))
}

/** 위 폴더로 가고 방금 떠난 폴더를 고른다. 펼쳐 둔 것은 그대로 */
export async function goUp(serverId: string): Promise<string | null> {
  const from = useFiles.getState().trees[serverId]?.root
  if (!from || from === '/') return null
  const message = await go(serverId, parentOf(from))
  if (!message && useFiles.getState().trees[serverId]?.root === parentOf(from)) change(serverId, () => ({ selected: from, reveal: from }))
  return message
}

export const clearReveal = (serverId: string): void => change(serverId, () => ({ reveal: null }))

/** 펼친 폴더를 상한까지. 보이는 것이 먼저 */
function remembered(tree: Tree): string[] {
  const open = Object.keys(tree.expanded).filter((path) => tree.expanded[path])
  if (open.length <= treeExpandedMax) return open
  const shown = new Set(shownFolders(tree))
  return [...open.filter((path) => shown.has(path)), ...open.filter((path) => !shown.has(path))].slice(0, treeExpandedMax)
}

/** 껐다 켤 때 돌려놓을 모양. 아직 보지 않은 서버의 것은 적혀 있던 그대로 */
export function treeLayouts({ trees, saved }: Files): Record<string, TreeLayout> {
  const now = Object.entries(trees).map(([id, t]) => [id, { root: t.root, expanded: remembered(t), selected: t.selected }] as const)
  return { ...saved, ...Object.fromEntries(now) }
}

/** 지난번에 적어 둔 것을 받는다. 읽는 것은 그 서버를 볼 때 */
export const restoreTrees = (saved: Record<string, TreeLayout>): void => useFiles.setState({ saved })

function go(serverId: string, path: string): Promise<string | null> {
  const before = going.get(serverId)
  if (before && useFiles.getState().busy[serverId]?.go === path) return before
  const done = move(serverId, path)
  going.set(serverId, done)
  setBusy(serverId, { go: path })
  void done.finally(() => going.get(serverId) === done && setBusy(serverId, { go: undefined }))
  return done
}

async function move(serverId: string, path: string): Promise<string | null> {
  const mine = ticket(`${serverId}\0go`)
  let result = await api.files.list(serverId, path)
  if (!mine()) return null
  // 사용자가 가려던 곳이라 바로 묻는다
  if (!result.ok && result.code === 'need-admin' && (await askOpen(serverId, path))) {
    result = await api.files.list(serverId, path)
    if (!mine()) return null
  }
  if (!result.ok) return result.message
  // 겹친 /와 . ..은 main이 정리해서 돌려준다
  const root = result.value.path
  latest.delete(folderKey(serverId, root))
  change(serverId, (t) => ({ ...listed({ ...t, root }, result.value), root }))
  return null
}

// 거절됐던 폴더를 다시 읽고, 그 아래 펼쳐 둔 것도 마저 읽는다
onUnlocked((serverId) => {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  const denied = Object.keys(tree.folders).filter((path) => tree.folders[path]?.code === 'need-admin')
  if (denied.length) void readMany(serverId, denied).then(() => openTree(serverId))
})

/** 로그인에 쓰는 것. 바뀌면 다른 곳일 수 있어 처음부터 읽는다 */
export const loginOf = ({ host, port, user, auth }: Server): string => JSON.stringify([host, port, user, { ...auth, saved: undefined }])

useData.subscribe((data, before) => {
  if (!data.loaded || data.servers === before.servers) return
  const was = new Map(before.servers.map((s) => [s.id, loginOf(s)]))
  const same = new Set(data.servers.filter((s) => (was.get(s.id) ?? loginOf(s)) === loginOf(s)).map((s) => s.id))
  const keep = <T>(all: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([id]) => same.has(id)))
  for (const id of was.keys()) if (!same.has(id)) latest.delete(id)
  useFiles.setState((s) => ({ trees: keep(s.trees), failed: keep(s.failed), saved: keep(s.saved) }))
})

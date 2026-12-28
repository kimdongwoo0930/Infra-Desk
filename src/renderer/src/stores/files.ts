// 파일 트리의 서버별 상태. 위치, 펼친 폴더, 고른 파일을 기억한다.
// 실패한 것은 사용자가 [다시 시도]·[새로고침]이나 폴더를 누를 때만 다시 읽는다
import { create } from 'zustand'
import type { FileEntry, FileList, Server } from '../../../shared/models'
import { api } from '../api'
import { useData } from './data'

export interface Folder {
  entries?: FileEntry[]
  truncated?: boolean
  error?: string
  loading: boolean
}

export interface Tree {
  home: string
  root: string
  expanded: Record<string, boolean>
  selected: string | null
  folders: Record<string, Folder>
}

interface Files {
  trees: Record<string, Tree>
  /** 로그인 폴더를 알아내지 못한 까닭 */
  failed: Record<string, string>
  /** 서버마다 돌고 있는 새로고침과 가고 있는 경로 */
  busy: Record<string, { refresh?: boolean; go?: string }>
}

export const useFiles = create<Files>()(() => ({ trees: {}, failed: {}, busy: {} }))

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
  const folders = { ...tree.folders, [list.path]: { entries: list.entries, truncated: list.truncated, loading: false } }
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

/** 다시 읽을 때는 이전 값을 둔 채 바꾼다 */
export async function readFolder(serverId: string, path: string): Promise<void> {
  const mine = ticket(folderKey(serverId, path))
  setFolder(serverId, path, (old) => ({ ...old, error: undefined, loading: true }))
  const result = await api.files.list(serverId, path)
  if (!mine()) return
  // 그사이 사라져서 빠진 폴더의 답은 버린다
  if (!useFiles.getState().trees[serverId]?.folders[path]) return
  if (!result.ok) return setFolder(serverId, path, (old) => ({ ...old, error: result.message, loading: false }))
  change(serverId, (t) => listed(t, { ...result.value, path }))
}

/** 루트와 펼쳐서 보이는 폴더들 */
function shownFolders(tree: Tree): string[] {
  const visible = (path: string): boolean => {
    for (let at = path; at !== tree.root; at = at.slice(0, at.lastIndexOf('/')) || '/') {
      if (!tree.expanded[at] || at === '/') return false
    }
    return true
  }
  return [tree.root, ...Object.keys(tree.expanded).filter((p) => p !== tree.root && visible(p))]
}

const opening = new Set<string>()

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
    useFiles.setState((s) => ({
      trees: { ...s.trees, [serverId]: { home: home.value, root: home.value, expanded: {}, selected: null, folders: {} } }
    }))
  }
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  await Promise.all(
    shownFolders(tree)
      .filter((p) => {
        const folder = tree.folders[p]
        return !folder?.entries && !folder?.loading && !folder?.error
      })
      .map((p) => {
        setFolder(serverId, p, (old) => ({ ...old, loading: true }))
        return readFolder(serverId, p)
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
  const reads = shown.map((path) => {
    setFolder(serverId, path, (old) => ({ ...old, loading: true }))
    return readFolder(serverId, path)
  })
  void Promise.allSettled(reads).then(() => setBusy(serverId, { refresh: false }))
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

export const selectPath = (serverId: string, path: string): void => change(serverId, () => ({ selected: path }))

/** 가고 있는 경로의 답. 같은 곳을 또 청하면 같이 기다린다 */
const going = new Map<string, Promise<string | null>>()

/** 직접 입력한 경로로 간다. 안 되면 오류 글을 돌려준다 */
export async function goToPath(serverId: string, input: string): Promise<string | null> {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return null
  const path = input.trim().replace(/^~(?=\/|$)/, () => tree.home)
  if (!path.startsWith('/')) return '/로 시작하는 경로를 넣어주세요'
  return go(serverId, path)
}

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
  const result = await api.files.list(serverId, path)
  if (!mine()) return null
  if (!result.ok) return result.message
  // 겹친 /와 . ..은 main이 정리해서 돌려준다
  const root = result.value.path
  latest.delete(folderKey(serverId, root))
  change(serverId, (t) => ({ ...listed({ ...t, root }, result.value), root }))
  return null
}

/** 로그인에 쓰는 것. 바뀌면 다른 곳일 수 있어 처음부터 읽는다 */
export const loginOf = ({ host, port, user, auth }: Server): string => JSON.stringify([host, port, user, { ...auth, saved: undefined }])

useData.subscribe((data, before) => {
  if (!data.loaded || data.servers === before.servers) return
  const was = new Map(before.servers.map((s) => [s.id, loginOf(s)]))
  const same = new Set(data.servers.filter((s) => (was.get(s.id) ?? loginOf(s)) === loginOf(s)).map((s) => s.id))
  const keep = <T>(all: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([id]) => same.has(id)))
  for (const id of was.keys()) if (!same.has(id)) latest.delete(id)
  useFiles.setState((s) => ({ trees: keep(s.trees), failed: keep(s.failed) }))
})

// 파일 트리의 서버별 상태. 위치, 펼친 폴더, 고른 파일을 기억한다
import { create } from 'zustand'
import type { FileEntry } from '../../../shared/models'
import { api } from '../api'
import { useData } from './data'

export interface Folder {
  entries?: FileEntry[]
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

export const useFiles = create<{ trees: Record<string, Tree> }>()(() => ({ trees: {} }))

/** 그사이 지워진 서버의 상태는 다시 만들지 않는다 */
function change(serverId: string, update: (tree: Tree) => Partial<Tree>): void {
  useFiles.setState((s) => {
    const tree = s.trees[serverId]
    return tree ? { trees: { ...s.trees, [serverId]: { ...tree, ...update(tree) } } } : {}
  })
}

const setFolder = (serverId: string, path: string, folder: (old?: Folder) => Folder): void =>
  change(serverId, (t) => ({ folders: { ...t.folders, [path]: folder(t.folders[path]) } }))

/** 다시 읽을 때는 이전 값을 둔 채 바꾼다 */
export async function readFolder(serverId: string, path: string): Promise<void> {
  setFolder(serverId, path, (old) => ({ ...old, loading: true }))
  const result = await api.files.list(serverId, path)
  setFolder(serverId, path, (old) =>
    result.ok
      ? { entries: result.value, loading: false }
      : { entries: old?.entries, error: result.message, loading: false }
  )
}

/** 처음이면 로그인 폴더에서 시작하고, 아직 못 읽은 폴더만 읽는다 */
export async function openTree(serverId: string): Promise<void> {
  if (!useFiles.getState().trees[serverId]) {
    const home = await api.files.home(serverId)
    if (!home.ok || useFiles.getState().trees[serverId]) return
    useFiles.setState((s) => ({
      trees: {
        ...s.trees,
        [serverId]: { home: home.value, root: home.value, expanded: {}, selected: null, folders: {} }
      }
    }))
  }
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  const shown = [tree.root, ...Object.keys(tree.expanded).filter((p) => tree.expanded[p])]
  await Promise.all(
    shown.filter((p) => !tree.folders[p]?.entries && !tree.folders[p]?.loading).map((p) => readFolder(serverId, p))
  )
}

export function refreshTree(serverId: string): void {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return void openTree(serverId)
  for (const path of [tree.root, ...Object.keys(tree.expanded).filter((p) => tree.expanded[p])]) {
    void readFolder(serverId, path)
  }
}

export function toggleFolder(serverId: string, path: string): void {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return
  const open = !tree.expanded[path]
  change(serverId, (t) => ({ expanded: { ...t.expanded, [path]: open } }))
  if (open && !tree.folders[path]?.entries) void readFolder(serverId, path)
}

export const selectPath = (serverId: string, path: string): void => change(serverId, () => ({ selected: path }))

/** 직접 입력한 경로로 간다. 없으면 오류 글을 돌려준다 */
export async function goToPath(serverId: string, input: string): Promise<string | null> {
  const tree = useFiles.getState().trees[serverId]
  if (!tree) return null
  let path = input.trim().replace(/^~(?=\/|$)/, tree.home)
  if (path.length > 1) path = path.replace(/\/+$/, '')
  if (!path.startsWith('/')) return '/로 시작하는 경로를 넣어주세요'
  const result = await api.files.list(serverId, path)
  if (!result.ok) return result.message
  change(serverId, (t) => ({ root: path, folders: { ...t.folders, [path]: { entries: result.value, loading: false } } }))
  return null
}

useData.subscribe((data, before) => {
  if (!data.loaded || data.servers === before.servers) return
  const ids = new Set(data.servers.map((s) => s.id))
  useFiles.setState((s) => ({ trees: Object.fromEntries(Object.entries(s.trees).filter(([id]) => ids.has(id))) }))
})

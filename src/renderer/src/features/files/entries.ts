// 트리의 줄에 대해 여러 곳이 같이 보는 것
import type { FileEntry } from '../../../../shared/models'
import type { Tree } from '../../stores/files'

export const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
export const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`)

/** 펼칠 수 있는 것. 폴더와 폴더를 가리키는 링크 */
export const isFolder = (entry: FileEntry): boolean => entry.kind === 'dir' || entry.linkTo === 'dir'

/** 열 수 없는 까닭 */
export function closed(entry: FileEntry): string | undefined {
  if (entry.unopenable) return '이름이 UTF-8이 아니라 열 수 없어요'
  return entry.kind === 'other' || entry.linkTo === 'other' ? '열 수 없는 종류의 파일이에요' : undefined
}

export const entryAt = (tree: Tree, path: string): FileEntry | undefined => tree.folders[parentOf(path)]?.entries?.find((entry) => entry.path === path)

/** 트리에 보이는 폴더인지. 위가 모두 펼쳐져 있다 */
function shown(tree: Tree, path: string): boolean {
  for (let at = path; at !== tree.root; at = parentOf(at)) if (at === '/' || !tree.expanded[at]) return false
  return true
}

/** 새로 만들거나 붙여넣을 폴더: 폴더면 그 안, 파일이면 그 파일의 폴더, 없으면 뿌리 */
export function folderFor(tree: Tree, path: string | null | undefined): string {
  const entry = path ? entryAt(tree, path) : undefined
  if (!entry || !shown(tree, parentOf(entry.path))) return tree.root
  return isFolder(entry) && !entry.unopenable ? entry.path : parentOf(entry.path)
}

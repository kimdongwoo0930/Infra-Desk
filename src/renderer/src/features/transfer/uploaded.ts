// 업로드가 끝난 뒤: 트리를 다시 읽고 열린 편집기를 다시 견준다. [트리에서 보기]
import type { Transfer } from '../../../../shared/models/transfer'
import { joinPath } from '../../../../shared/rules/path'
import { uploadRereadAgainMs, uploadRereadBatchMs } from '../../config/transfer'
import { statusOf } from '../../lib/status'
import { useData } from '../../stores/data'
import { goToPath, readFolder, refreshInside, showPaths, unfoldTo, useFiles } from '../../stores/files'
import { notify } from '../../stores/notices'
import { recheckDoc } from '../editor/save'
import { docKey, useDocs } from '../editor/store'
import { inside } from '../files/entries'

/** 서버마다 다시 읽을 폴더. 끊긴 동안에는 남겨 둔다 */
const stale = new Map<string, Set<string>>()
let timer: ReturnType<typeof setTimeout> | undefined
let watching: (() => void) | undefined

const connected = (serverId: string): boolean => statusOf(useData.getState().statuses, serverId) === 'connected'

function recheckOpen(serverId: string, folder: string): void {
  const prefix = docKey(serverId, '')
  for (const [key, doc] of Object.entries(useDocs.getState().docs)) {
    if (!key.startsWith(prefix)) continue
    const path = key.slice(prefix.length)
    if (inside(path, folder) || (doc.file?.realPath !== undefined && inside(doc.file.realPath, folder))) recheckDoc(serverId, path)
  }
}

function flush(): void {
  timer = undefined
  for (const [serverId, folders] of [...stale]) {
    const known = useData.getState().servers.some((one) => one.id === serverId)
    if (known && !connected(serverId)) continue
    stale.delete(serverId)
    if (!known) continue
    for (const folder of folders) {
      refreshInside(serverId, folder)
      recheckOpen(serverId, folder)
    }
  }
  if (!stale.size) {
    watching?.()
    watching = undefined
  } else watching ??= useData.subscribe(() => [...stale.keys()].some(connected) && later())
}

const later = (): void => void (timer ??= setTimeout(flush, uploadRereadBatchMs))

function mark(serverId: string, folder: string): void {
  stale.set(serverId, (stale.get(serverId) ?? new Set()).add(folder))
  later()
}

/** 업로드 한 줄이 끝났다. 일부만 됐거나 취소한 것도 */
export function uploadEnded({ serverId, folder, state }: Transfer): void {
  if (folder === undefined) return
  mark(serverId, folder)
  if (state !== 'done') setTimeout(() => mark(serverId, folder), uploadRereadAgainMs)
}

/** [트리에서 보기]: 올린 폴더를 펼치고 올린 것을 색칠한다 */
export async function showInTree({ serverId, folder, name }: Transfer): Promise<void> {
  if (folder === undefined) return
  const tree = useFiles.getState().trees[serverId]
  const warn = (title: string): void => notify({ tag: 'transfer', tone: 'warning', title })
  if (!tree || !connected(serverId)) return warn('서버에 연결되면 볼 수 있어요')
  if (inside(folder, tree.root)) await unfoldTo(serverId, folder)
  else {
    const why = await goToPath(serverId, folder)
    if (why) return warn(why)
  }
  await readFolder(serverId, folder)
  const now = useFiles.getState().trees[serverId]
  if (!now) return
  const made = joinPath(folder, name)
  const hidden = name.startsWith('.') && useData.getState().settings?.files.showHidden === false
  const there = !hidden && now.folders[folder]?.entries?.some((entry) => entry.path === made)
  showPaths(serverId, there ? [made] : folder === now.root ? [] : [folder])
}

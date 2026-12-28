// 파일 작업의 화면 상태와 순서: 새로 만들기, 이름 바꾸기, 삭제, 복사와 붙여넣기. 서버에 하는 일은 모두 main이 한다
import { create } from 'zustand'
import type { PasteLook, PasteMode, RemoveCount, RemoveItem, Renamed } from '../../../../shared/models'
import { copyMaxChars, fileSelectionMax, fileTabsMax } from '../../../../shared/config/limits'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { moveTree, readFolder, showPaths, toggleFolder, useFiles } from '../../stores/files'
import { notify, shortName } from '../../stores/notices'
import { moveFileTabs, openFile, removeTab, tabsOf, useUi } from '../../stores/ui'
import { docKey, moveDocs, patchDoc, useDocs } from '../editor/store'
import { askWork, type WorkVerb } from '../sudo/ask'
import { baseName, folderFor, inside, parentOf } from './entries'

export interface Edit {
  serverId: string
  kind: 'file' | 'dir' | 'rename'
  folder: string
  /** 이름을 바꾸는 것 */
  path?: string
  error?: string
  sending?: boolean
}

export interface Deleting {
  serverId: string
  ticket: number
  items: RemoveItem[]
  /** 다 세기 전에는 없다 */
  count?: RemoveCount
  /** 관리자 권한으로 지운다 */
  admin?: true
}

export type SameChoice = 'overwrite' | 'skip' | 'rename'

export interface SameName {
  look: PasteLook
  folder: string
  index: number
  total: number
  /** 뒤에 남은 같은 이름의 수 */
  rest: number
  /** undefined면 모두 취소 */
  answer(choice: SameChoice | undefined, all?: boolean): void
}

interface Work {
  edit: Edit | null
  deleting: Deleting | null
  /** 앱 안에만 기억한다. OS의 클립보드에 넣지 않는다 */
  clip: { serverId: string; paths: string[] } | null
  /** 서버마다 도는 붙여넣기의 지금 이름 */
  pasting: Record<string, string>
  removing: Record<string, string>
  sameName: SameName | null
}

export const useWork = create<Work>()(() => ({ edit: null, deleting: null, clip: null, pasting: {}, removing: {}, sameName: null }))

const treeOf = (serverId: string) => useFiles.getState().trees[serverId]
const warn = (title: string, body?: string): void => notify({ tag: 'file-work', tone: 'warning', title, ...(body && { body }) })
const without = (all: Record<string, string>, id: string): Record<string, string> => {
  const { [id]: _gone, ...rest } = all
  return rest
}

/** 그 폴더가 트리에 있으면 다시 읽는다 */
async function reread(serverId: string, folder: string): Promise<void> {
  if (treeOf(serverId)?.folders[folder]) await readFolder(serverId, folder)
}

/** 접혀 있으면 편다 */
function unfold(serverId: string, folder: string): void {
  const tree = treeOf(serverId)
  if (tree && folder !== tree.root && !tree.expanded[folder]) toggleFolder(serverId, folder)
}

/**
 * 일반 권한으로 해 보고, 권한이 없다고 하면 창을 띄워 관리자 권한으로 한 번 더. 창에서 그만두면 null
 */
async function elevating<T extends { ok: boolean; code?: string }>(serverId: string, verb: WorkVerb, at: string, call: (asAdmin: boolean) => Promise<T>): Promise<T | null> {
  const first = await call(false)
  if (first.ok || first.code !== 'need-admin') return first
  return (await askWork(serverId, verb, at)) ? call(true) : null
}

// ── 새로 만들기와 이름 바꾸기 ──

export function startNew(serverId: string, kind: 'file' | 'dir', at?: string | null): void {
  const tree = treeOf(serverId)
  if (!tree) return
  const folder = folderFor(tree, at === undefined ? tree.selected : at)
  unfold(serverId, folder)
  useWork.setState({ edit: { serverId, kind, folder } })
}

export const startRename = (serverId: string, path: string): void => useWork.setState({ edit: { serverId, kind: 'rename', folder: parentOf(path), path } })

export const cancelEdit = (): void => useWork.setState({ edit: null })

/** 만들거나 바꾼다. 된 경로를 돌려주고, 안 되면 칸을 닫지 않고 까닭을 적는다 */
export async function submitEdit(typed: string): Promise<string | undefined> {
  const edit = useWork.getState().edit
  if (!edit || edit.sending) return
  const { serverId, folder, path } = edit
  if (!typed.trim()) return void cancelEdit()
  useWork.setState({ edit: { ...edit, sending: true, error: undefined } })
  const mine = (): boolean => useWork.getState().edit?.sending === true && useWork.getState().edit?.folder === folder
  const failed = (message: string): void => {
    if (mine()) useWork.setState({ edit: { ...edit, sending: false, error: message } })
    else warn(message)
  }

  if (edit.kind === 'rename') {
    const result = await elevating(serverId, 'rename', folder, (asAdmin) => api.files.rename(serverId, path!, typed, asAdmin))
    if (!result) return void cancelEdit()
    if (!result.ok) return void failed(result.message)
    follow(serverId, result.value)
    if (mine()) cancelEdit()
    if (result.value.to === path) return path
    await reread(serverId, folder)
    showPaths(serverId, [result.value.to])
    return result.value.to
  }

  const kind = edit.kind
  const result = await elevating(serverId, 'create', folder, (asAdmin) => api.files.create(serverId, folder, typed, kind, asAdmin))
  if (!result) return void cancelEdit()
  if (!result.ok) return void failed(result.message)
  if (mine()) cancelEdit()
  await reread(serverId, folder)
  showPaths(serverId, [result.value])
  if (edit.kind === 'file' && !openFile(serverId, result.value)) warn(`파일 탭은 서버마다 ${fileTabsMax}개까지 열 수 있어요`)
  return result.value
}

/** 열어 둔 것이 새 이름을 따라간다 */
function follow(serverId: string, { from, to, realFrom, realTo }: Renamed): void {
  if (from === to) return
  const map = (path: string): string => (inside(path, from) ? to + path.slice(from.length) : path)
  const real = (path: string): string => (inside(path, realFrom) ? realTo + path.slice(realFrom.length) : path)
  moveFileTabs(serverId, map)
  moveDocs(serverId, map, real)
  moveTree(serverId, map)
  const { clip } = useWork.getState()
  if (clip?.serverId === serverId) useWork.setState({ clip: { serverId, paths: clip.paths.map(map) } })
}

// ── 경로 복사와 복사 ──

export function copyPaths(paths: string[]): void {
  // 줄바꿈이 있는 이름을 터미널에 붙이면 그 뒤가 명령으로 돈다
  if (paths.some((path) => /[\p{Cc}\u2028\u2029]/u.test(path))) return warn('이름에 제어 글자가 있어서 경로를 복사하지 않았어요')
  const text = paths.join('\n')
  if (text.length > copyMaxChars) return warn('경로가 너무 길어서 복사하지 않았어요', '적게 골라서 다시 해 주세요')
  window.api.copyText(text)
}

export function copyItems(serverId: string, paths: string[]): void {
  if (paths.length > fileSelectionMax) return warn(`한 번에 ${fileSelectionMax}개까지 복사할 수 있어요`)
  if (paths.length) useWork.setState({ clip: { serverId, paths } })
}

// ── 삭제 ──

export async function askRemove(serverId: string, paths: string[]): Promise<void> {
  if (!paths.length) return
  if (paths.length > fileSelectionMax) return warn(`한 번에 ${fileSelectionMax}개까지 삭제할 수 있어요`)
  if (useWork.getState().removing[serverId] !== undefined) return warn('삭제하는 중이에요')
  const look = await elevating(serverId, 'delete', parentOf(paths[0]!), (asAdmin) => api.files.removeLook(serverId, paths, asAdmin))
  if (!look) return
  if (!look.ok) {
    warn(look.message)
    // 없어졌으면 트리가 옛것이다
    if (look.code === 'not-found') for (const folder of new Set(paths.map(parentOf))) void reread(serverId, folder)
    return
  }
  const { ticket, items, admin } = look.value
  useWork.setState({ deleting: { serverId, ticket, items, admin } })
  const counted = await api.files.removeCount(serverId, ticket)
  const now = useWork.getState().deleting
  if (now?.ticket !== ticket || now.serverId !== serverId) return
  useWork.setState({ deleting: { ...now, count: counted.ok ? counted.value : { files: 0, bytes: 0, unknown: true } } })
}

export function cancelRemove(): void {
  const { deleting } = useWork.getState()
  if (!deleting) return
  useWork.setState({ deleting: null })
  void api.files.removeDrop(deleting.serverId).catch(() => {})
}

export async function confirmRemove(): Promise<void> {
  const { deleting } = useWork.getState()
  if (!deleting?.count) return
  const { serverId, ticket, items } = deleting
  const name = items.length === 1 ? revealed(baseName(items[0]!.path)) : `${items.length}개 항목`
  useWork.setState((s) => ({ deleting: null, removing: { ...s.removing, [serverId]: name } }))
  const result = await api.files.remove(serverId, ticket)
  useWork.setState((s) => ({ removing: without(s.removing, serverId) }))
  if (!result.ok) warn(result.message)
  else {
    afterRemove(serverId, result.value.removed)
    const [first] = result.value.failed
    if (first) warn(result.value.removed.length ? '일부를 삭제하지 못했어요' : '삭제하지 못했어요', `${shortName(revealed(baseName(first.path)))}: ${first.message}`)
  }
  for (const folder of new Set(items.map(({ path }) => parentOf(path)))) await reread(serverId, folder)
  // 폴더의 일부만 지워졌을 수 있다. 펼쳐 둔 안쪽도 다시 읽는다
  if (!result.ok || result.value.failed.length) {
    for (const folder of Object.keys(treeOf(serverId)?.folders ?? {})) if (items.some(({ path }) => inside(folder, path))) void reread(serverId, folder)
  }
}

/** 지운 것의 탭: 고친 것이 없으면 닫고, 있으면 남겨서 저장하면 다시 만들 수 있게 */
function afterRemove(serverId: string, removed: string[]): void {
  const gone = (path: string | undefined): boolean => path !== undefined && removed.some((folder) => inside(path, folder))
  for (const tab of tabsOf(useUi.getState().tabs, serverId).tabs) {
    if (tab.kind !== 'file') continue
    const key = docKey(serverId, tab.path)
    const doc = useDocs.getState().docs[key]
    if (!gone(tab.path) && !gone(doc?.file?.realPath)) continue
    if (doc?.dirty || !gone(tab.path)) patchDoc(key, { stale: 'gone' })
    else removeTab(serverId, tab.id)
  }
  const { clip } = useWork.getState()
  if (clip?.serverId === serverId) {
    const paths = clip.paths.filter((path) => !gone(path))
    useWork.setState({ clip: paths.length ? { serverId, paths } : null })
  }
  const tree = treeOf(serverId)
  if (tree && (gone(tree.selected ?? undefined) || tree.picked?.some(gone))) showPaths(serverId, [])
}

// ── 붙여넣기 ──

/** 그만두기를 누른 서버 */
const stopped = new Set<string>()

export function cancelPaste(serverId: string): void {
  stopped.add(serverId)
  const { sameName } = useWork.getState()
  sameName?.answer(undefined)
  void api.files.pasteCancel(serverId).catch(() => {})
}

const askSame = (question: Omit<SameName, 'answer'>): Promise<{ choice: SameChoice | undefined; all: boolean }> =>
  new Promise((resolve) => {
    useWork.setState({
      sameName: {
        ...question,
        answer: (choice, all = false) => {
          useWork.setState({ sameName: null })
          resolve({ choice, all })
        }
      }
    })
  })

export async function paste(serverId: string, folder: string): Promise<void> {
  const { clip, pasting, sameName } = useWork.getState()
  if (!clip || clip.serverId !== serverId) return
  // 같은 이름을 묻는 창은 하나다
  if (pasting[serverId] !== undefined || sameName) return warn('복사하는 중이에요')
  const say = (name: string): void => useWork.setState((s) => ({ pasting: { ...s.pasting, [serverId]: name } }))
  stopped.delete(serverId)
  say(revealed(baseName(clip.paths[0]!)))
  const made: string[] = []
  try {
    // 한 번 관리자 권한으로 하기로 했으면 남은 것도
    let asAdmin = false
    const looked = await elevating(serverId, 'paste', folder, (admin) => api.files.pasteLook(serverId, clip.paths, folder, (asAdmin = admin)))
    if (!looked) return
    if (!looked.ok) return warn(looked.message)
    unfold(serverId, folder)
    const asks = (look: PasteLook): boolean => !look.same && look.to !== undefined
    const total = looked.value.length
    let forAll: SameChoice | undefined
    for (const [index, look] of looked.value.entries()) {
      if (stopped.has(serverId)) break
      let mode: PasteMode = look.same ? 'rename' : 'new'
      if (asks(look)) {
        // 폴더가 끼면 덮어쓰지 않는다. 모두에 고른 것이 덮어쓰기여도 다시 묻는다
        const overwritable = look.from.kind === 'file' && look.to!.kind === 'file'
        let choice = forAll === 'overwrite' && !overwritable ? undefined : forAll
        if (!choice) {
          const answer = await askSame({ look, folder, index: index + 1, total, rest: looked.value.slice(index + 1).filter(asks).length })
          if (!answer.choice) break
          choice = answer.choice
          if (answer.all) forAll = choice
        }
        if (choice === 'skip') continue
        mode = choice
      }
      say(revealed(look.name))
      let result = await api.files.paste(serverId, look.source, folder, mode, asAdmin)
      if (!result.ok && result.code === 'need-admin') {
        if (!(await askWork(serverId, 'paste', folder)) || stopped.has(serverId)) break
        asAdmin = true
        result = await api.files.paste(serverId, look.source, folder, mode, true)
      }
      if (result.ok) {
        made.push(result.value)
        await reread(serverId, folder)
        continue
      }
      if (result.code === 'cancelled') break
      warn(`${shortName(revealed(look.name))}: ${result.message}`)
      if (['disconnected', 'no-command', 'broken', 'unknown'].includes(result.code)) break
    }
  } finally {
    useWork.setState((s) => ({ pasting: without(s.pasting, serverId) }))
    stopped.delete(serverId)
    await reread(serverId, folder)
    if (made.length) showPaths(serverId, made)
  }
}

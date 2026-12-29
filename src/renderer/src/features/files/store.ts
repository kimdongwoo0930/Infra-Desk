// 파일 작업의 화면 상태와 순서: 새로 만들기, 이름 바꾸기, 삭제, 복사와 붙여넣기. 서버에 하는 일은 모두 main이 한다
import { create } from 'zustand'
import type { PasteInfo, PasteLook, PasteMode, RemoveCount, RemoveItem, Renamed } from '../../../../shared/models'
import { copyMaxChars, fileSelectionMax, fileTabsMax } from '../../../../shared/config/limits'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { pasteRereadMs, rereadAgainMs, removeLookNoticeMs } from '../../config/layout'
import { statusOf } from '../../lib/status'
import { useData } from '../../stores/data'
import { moveTree, pickedOf, readFolder, showPaths, toggleFolder, useFiles } from '../../stores/files'
import { notify, shortName } from '../../stores/notices'
import { moveFileTabs, openFile, removeTab, selectServer, tabsOf, useUi } from '../../stores/ui'
import { checkFileName, freeName, sameNameKey } from '../../../../shared/rules/fileName'
import { joinPath } from '../../../../shared/rules/path'
import { sizeText } from '../editor/describe'
import { askSameName, useSameName, type Question } from '../sameName/store'
import { docKey, moveDocs, patchDoc, reloadDoc, useDocs } from '../editor/store'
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

type SameChoice = 'overwrite' | 'skip' | 'rename'

interface Work {
  edit: Edit | null
  deleting: Deleting | null
  /** 앱 안에만 기억한다. OS의 클립보드에 넣지 않는다 */
  clip: { serverId: string; paths: string[] } | null
  /** 서버마다 도는 붙여넣기의 지금 이름 */
  pasting: Record<string, string>
  removing: Record<string, string>
  /** 삭제할 것을 살펴보는 것이 길어진 서버 */
  looking: Record<string, true>
  /** 붙여넣은 것. 트리가 포커스를 옮긴 뒤 비운다 */
  landing: { serverId: string; path: string } | null
  /** 삭제가 끝날 때마다 오른다. 트리가 떠난 포커스를 다음 줄로 가져온다 */
  removed: number
  /** 살펴보기를 [취소]할 때마다 오른다. 트리가 잃은 포커스를 있던 줄로 가져온다 */
  lookStopped: number
}

export const useWork = create<Work>()(() => ({ edit: null, deleting: null, clip: null, pasting: {}, removing: {}, looking: {}, landing: null, removed: 0, lookStopped: 0 }))

const treeOf = (serverId: string) => useFiles.getState().trees[serverId]
const warn = (title: string, body?: string): void => notify({ tag: 'file-work', tone: 'warning', title, ...(body && { body }) })
const without = <T>(all: Record<string, T>, id: string): Record<string, T> => {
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

/** to나 그 안의 경로로 열려 있는 파일 탭. from과 그 안의 것은 함께 옮겨 가는 것이라 뺀다 */
const tabsAt = (serverId: string, from: string, to: string) =>
  tabsOf(useUi.getState().tabs, serverId).tabs.flatMap((tab) => (tab.kind === 'file' && inside(tab.path, to) && !inside(tab.path, from) ? [tab] : []))
const isDirty = (serverId: string, path: string): boolean => useDocs.getState().docs[docKey(serverId, path)]?.dirty === true

/** 저장하는 중이라 못 바꿨으면 저장이 끝날 때 그 글을 지운다 */
function clearWhenSaved(serverId: string, path: string): void {
  const prefix = docKey(serverId, path)
  const saving = (): boolean => Object.entries(useDocs.getState().docs).some(([key, doc]) => doc.saving && (key === prefix || key.startsWith(`${prefix}/`)))
  const clear = (): void => useWork.setState((s) => (s.edit?.path === path && s.edit.error ? { edit: { ...s.edit, error: undefined } } : {}))
  if (!saving()) return
  const stop = useDocs.subscribe(() => {
    if (saving()) return
    stop()
    clear()
  })
}

/**
 * 만들거나 바꾼다. 된 경로를 돌려주고, 안 되면 칸을 닫지 않고 까닭을 적는다.
 * left는 다른 곳을 눌러서 온 것: 안 되면 칸을 닫고 알림으로 말한다
 */
export async function submitEdit(typed: string, left = false): Promise<string | undefined> {
  const edit = useWork.getState().edit
  if (!edit || edit.sending) return
  const { serverId, folder, path } = edit
  if (!typed.trim()) return void cancelEdit()
  useWork.setState({ edit: { ...edit, sending: true, error: undefined } })
  const mine = (): boolean => useWork.getState().edit?.sending === true && useWork.getState().edit?.folder === folder
  const failed = (message: string): void => {
    if (mine() && left) {
      cancelEdit()
      warn(message)
    } else if (mine()) useWork.setState({ edit: { ...edit, sending: false, error: message } })
    else warn(message)
  }
  // 비밀번호 창에서 그만뒀다. 치던 이름은 남긴다
  const gaveUp = (): void => {
    if (!mine()) return
    if (left) cancelEdit()
    else useWork.setState({ edit: { ...edit, sending: false, error: undefined } })
  }

  if (edit.kind === 'rename') {
    const checked = checkFileName(typed)
    if (checked.ok && typed !== baseName(path!)) {
      // 옮겨 갈 이름에 저장 안 한 글이 있으면 서버에 보내기 전에 막는다. 그 글이 사라지지 않게
      const held = tabsAt(serverId, path!, joinPath(folder, checked.name)).find((tab) => isDirty(serverId, tab.path))
      // 폴더의 이름을 바꿀 때는 그 안의 어느 것인지 보이게
      if (held) return void failed(`저장 안 한 ${shortName(revealed(held.path.slice(joinPath(folder, '').length)))} 탭이 열려 있어요`)
    }
    const result = await elevating(serverId, 'rename', folder, (asAdmin) => api.files.rename(serverId, path!, typed, asAdmin))
    if (!result) return void gaveUp()
    if (!result.ok) {
      failed(result.message)
      if (result.code === 'busy') clearWhenSaved(serverId, path!)
      return
    }
    follow(serverId, result.value)
    if (mine()) cancelEdit()
    if (result.value.to === path) return path
    await reread(serverId, folder)
    showPaths(serverId, [result.value.to])
    return result.value.to
  }

  const kind = edit.kind
  const result = await elevating(serverId, 'create', folder, (asAdmin) => api.files.create(serverId, folder, typed, kind, asAdmin))
  if (!result) return void gaveUp()
  if (!result.ok) return void failed(result.message)
  if (mine()) cancelEdit()
  await reread(serverId, folder)
  showPaths(serverId, [result.value])
  // 없어진 파일의 탭이 그 이름으로 남아 있었으면: 고친 것이 없으면 다시 읽고, 있으면 저장할 때 견주게
  const old = useDocs.getState().docs[docKey(serverId, result.value)]
  if (old?.stale === 'gone') {
    if (old.dirty) patchDoc(docKey(serverId, result.value), { stale: 'changed' })
    else void reloadDoc(serverId, result.value)
  }
  if (edit.kind === 'file' && !openFile(serverId, result.value)) warn(`파일 탭은 서버마다 ${fileTabsMax}개까지 열 수 있어요`)
  return result.value
}

/** 열어 둔 것이 새 이름을 따라간다 */
function follow(serverId: string, { from, to, realFrom, realTo }: Renamed): void {
  if (from === to) return
  // 옮겨 갈 이름의 탭은 닫는다. 그사이 고친 것이 있으면 그 탭은 두고, 그 자리로 갈 것은 옮기지 않는다. 같은 id가 둘이 되지 않게
  const taken = new Set<string>()
  for (const tab of tabsAt(serverId, from, to)) {
    if (isDirty(serverId, tab.path)) {
      taken.add(tab.path)
      patchDoc(docKey(serverId, tab.path), { stale: 'changed' })
    } else removeTab(serverId, tab.id)
  }
  const map = (path: string): string => {
    const next = inside(path, from) ? to + path.slice(from.length) : path
    return taken.has(next) ? path : next
  }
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

/** 서버마다 살펴보는 삭제는 하나. 그동안 또 누른 것은 흘린다 */
const looks = new Map<string, object>()

const hideLooking = (serverId: string): void => useWork.setState((s) => ({ looking: without(s.looking, serverId) }))

export function cancelLook(serverId: string): void {
  looks.delete(serverId)
  hideLooking(serverId)
  useWork.setState((s) => ({ lookStopped: s.lookStopped + 1 }))
  void api.files.removeDrop(serverId).catch(() => {})
}

export async function askRemove(serverId: string, paths: string[]): Promise<void> {
  if (!paths.length || looks.has(serverId)) return
  if (paths.length > fileSelectionMax) return warn(`한 번에 ${fileSelectionMax}개까지 삭제할 수 있어요`)
  if (useWork.getState().removing[serverId] !== undefined) return warn('삭제하는 중이에요')
  const mine = {}
  looks.set(serverId, mine)
  const stopped = { ok: false as const, code: 'cancelled' as const, message: '' }
  const call = async (asAdmin: boolean) => {
    if (looks.get(serverId) !== mine) return stopped
    const timer = setTimeout(() => looks.get(serverId) === mine && useWork.setState((s) => ({ looking: { ...s.looking, [serverId]: true as const } })), removeLookNoticeMs)
    try {
      const result = await api.files.removeLook(serverId, paths, asAdmin)
      // 그만둔 뒤에는 비밀번호를 묻지 않는다
      return looks.get(serverId) === mine ? result : stopped
    } finally {
      clearTimeout(timer)
      hideLooking(serverId)
    }
  }
  let look: Awaited<ReturnType<typeof call>> | null
  try {
    look = await elevating(serverId, 'delete', parentOf(paths[0]!), call)
    if (looks.get(serverId) !== mine) return
  } finally {
    if (looks.get(serverId) === mine) looks.delete(serverId)
  }
  if (!look) return
  // 기다리는 동안 다른 서버를 보러 갔으면 그 화면 위에 띄우지 않는다
  const { view } = useUi.getState()
  if (view.kind !== 'server' || view.serverId !== serverId) {
    if (look.ok) void api.files.removeDrop(serverId).catch(() => {})
    return
  }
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
  const parents = [...new Set(items.map(({ path }) => parentOf(path)))]
  // 폴더의 일부만 지워졌을 수 있다. 펼쳐 둔 안쪽도 다시 읽는다
  const within = !result.ok || result.value.failed.length ? Object.keys(treeOf(serverId)?.folders ?? {}).filter((folder) => items.some(({ path }) => inside(folder, path))) : []
  for (const folder of parents) await reread(serverId, folder)
  for (const folder of within) void reread(serverId, folder)
  // 끊겨도 서버는 끝까지 지웠을 수 있다. 지금 못 읽었거나 아직 지우는 중일 수 있어 한 번 더 읽는다
  if (!result.ok && (result.code === 'disconnected' || result.code === 'unknown')) rereadAgain(serverId, items.map(({ path }) => path), within)
  useWork.setState((s) => ({ removed: s.removed + 1 }))
}

/**
 * 지운 것이 아직 트리에 있으면 간격을 늘려 가며 부모 폴더를 다시 읽는다. 다른 서버를 보거나 끊긴 동안에는 읽지 않는다.
 * 그사이나 그 뒤에 끊겼다 이어지면 그때 또. 금방 이어지면 서버의 상태는 바뀌지 않는다
 */
function rereadAgain(serverId: string, removed: string[], within: string[]): void {
  const connected = (): boolean => statusOf(useData.getState().statuses, serverId) === 'connected'
  const parents = [...new Set(removed.map(parentOf))]
  const read = (folders: string[]): Promise<unknown> => Promise.all(folders.map((folder) => reread(serverId, folder)))
  let lost = !connected()
  const stop = useData.subscribe((data) => {
    // 목록에서 지운 서버는 다시 연결되지 않는다
    if (!data.servers.some((one) => one.id === serverId)) return stop()
    if (!connected()) return void (lost = true)
    if (!lost) return
    stop()
    void read([...parents, ...within])
  })
  const left = (): boolean => removed.some((path) => treeOf(serverId)?.folders[parentOf(path)]?.entries?.some((entry) => entry.path === path))
  const later = ([wait, ...rest]: number[]): void => {
    if (wait === undefined) return
    setTimeout(async () => {
      if (!left()) return
      const { view } = useUi.getState()
      if (connected() && view.kind === 'server' && view.serverId === serverId) await read(parents)
      if (left()) later(rest)
    }, wait)
  }
  later(rereadAgainMs)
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
  const { asked } = useSameName.getState()
  if (asked?.serverId === serverId) asked.answer(undefined)
  void api.files.pasteCancel(serverId).catch(() => {})
}

/** 폴더가 끼면 덮어쓰지 않는다 */
const overwritable = (look: PasteLook): boolean => look.from.kind === 'file' && look.to!.kind === 'file'
/** 묻지 않고 할 수 있는 것 */
const decided = (look: PasteLook, choice: SameChoice | undefined): SameChoice | undefined => (choice === 'overwrite' && !overwritable(look) ? undefined : choice)

/** 트리가 아는 그 폴더의 이름들. 마지막에는 main이 다시 본다 */
const namesIn = (serverId: string, folder: string): Set<string> => new Set((treeOf(serverId)?.folders[folder]?.entries ?? []).map((entry) => sameNameKey(entry.name)))

function question(serverId: string, folder: string, look: PasteLook, note: string | undefined, rest: PasteLook[]): Question {
  const to = look.to!
  const isFolder = look.from.kind === 'dir'
  const what = (info: PasteInfo): string => (info.kind === 'dir' ? '폴더' : info.kind === 'link' ? '링크' : sizeText(info.size))
  const taken = namesIn(serverId, folder).add(sameNameKey(look.name))
  return {
    serverId,
    title: isFolder || to.kind === 'dir' ? '같은 이름의 폴더가 있어요' : '같은 이름의 파일이 있어요',
    path: joinPath(folder, look.name),
    note,
    there: { label: '서버에 있는 것', what: what(to), modifiedAt: to.modifiedAt },
    coming: { label: isFolder ? '붙여넣을 폴더' : '붙여넣을 파일', what: what(look.from), modifiedAt: look.from.modifiedAt },
    options: [
      { value: 'overwrite', label: '덮어쓰기', hint: overwritable(look) ? '서버 파일의 권한과 소유자는 그대로 둬요' : isFolder || to.kind === 'dir' ? '폴더는 덮어쓰지 않아요' : '파일끼리만 덮어써요', off: !overwritable(look) },
      { value: 'skip', label: '건너뛰기', hint: '이 항목은 붙여넣지 않아요' },
      { value: 'rename', label: '이름 바꿔서 붙여넣기', hint: '' }
    ],
    initial: 'rename',
    rename: {
      suggested: freeName(look.name, taken, isFolder),
      isFolder,
      verb: '붙여넣어요',
      check: async (typed) => {
        const checked = checkFileName(typed)
        if (!checked.ok) return checked.message
        return namesIn(serverId, folder).has(sameNameKey(checked.name)) ? '이미 있는 이름이에요' : null
      }
    },
    // 덮어쓰기는 파일에만 적용된다
    rest: (choice) => (choice === 'overwrite' ? rest.filter(overwritable) : rest).length,
    many: note !== undefined
  }
}

export async function paste(serverId: string, folder: string): Promise<void> {
  const { clip, pasting } = useWork.getState()
  if (!clip || clip.serverId !== serverId) return
  // 같은 이름을 묻는 창은 하나다
  if (pasting[serverId] !== undefined) return warn('복사하는 중이에요')
  const say = (name: string): void => useWork.setState((s) => ({ pasting: { ...s.pasting, [serverId]: name } }))
  stopped.delete(serverId)
  say(revealed(baseName(clip.paths[0]!)))
  const made: string[] = []
  useWork.setState({ landing: null })
  const chosen = (): string => {
    const tree = treeOf(serverId)
    return JSON.stringify(tree ? pickedOf(tree) : [])
  }
  const before = chosen()
  // 파일마다 다시 읽지 않고 이 간격으로. 읽기를 기다리지 않고 다음 파일로 간다
  let soon: ReturnType<typeof setTimeout> | undefined
  const rereadSoon = (): void => {
    soon ??= setTimeout(() => void reread(serverId, folder).finally(() => (soon = undefined)), pasteRereadMs)
  }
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
    const setting = useData.getState().settings?.files.onSameName ?? 'ask'
    const bySetting = (look: PasteLook): SameChoice | undefined => (setting === 'ask' ? undefined : decided(look, setting))
    for (const [index, look] of looked.value.entries()) {
      if (stopped.has(serverId)) break
      let mode: PasteMode = look.same ? 'rename' : 'new'
      let name: string | undefined
      if (asks(look)) {
        // 모두에 고른 것이 덮어쓰기여도 폴더는 다시 묻는다
        let choice = bySetting(look) ?? decided(look, forAll)
        if (!choice) {
          // 창은 그 서버의 화면 위에
          selectServer(serverId)
          const rest = looked.value.slice(index + 1).filter((one) => asks(one) && !bySetting(one))
          const note = total > 1 ? `붙여넣는 ${total}개 중 ${index + 1}번째` : undefined
          const answer = await askSameName(question(serverId, folder, look, note, rest), () => !stopped.has(serverId))
          if (!answer) break
          choice = answer.do as SameChoice
          // 적은 이름은 지금 것에만
          if (choice === 'rename') name = answer.name
          if (answer.all) forAll = choice
        }
        if (choice === 'skip') continue
        mode = choice
      }
      say(revealed(look.name))
      let result = await api.files.paste(serverId, look.source, folder, mode, asAdmin, name)
      if (!result.ok && result.code === 'need-admin') {
        if (!(await askWork(serverId, 'paste', folder)) || stopped.has(serverId)) break
        asAdmin = true
        result = await api.files.paste(serverId, look.source, folder, mode, true, name)
      }
      if (result.ok) {
        made.push(result.value)
        // 덮은 파일이 열려 있으면: 고친 것이 없으면 다시 읽고, 있으면 알린다
        if (mode === 'overwrite') {
          const key = docKey(serverId, result.value)
          if (isDirty(serverId, result.value)) patchDoc(key, { stale: 'changed' })
          else void reloadDoc(serverId, result.value)
        }
        rereadSoon()
        continue
      }
      if (result.code === 'cancelled') break
      warn(`${shortName(revealed(look.name))}: ${result.message}`)
      if (['disconnected', 'no-command', 'broken', 'unknown'].includes(result.code)) break
    }
  } finally {
    clearTimeout(soon)
    useWork.setState((s) => ({ pasting: without(s.pasting, serverId) }))
    stopped.delete(serverId)
    await reread(serverId, folder)
    // 그사이 다른 것을 골랐으면 그대로 둔다
    if (made.length && chosen() === before) {
      showPaths(serverId, made)
      useWork.setState({ landing: { serverId, path: made[0]! } })
    }
  }
}

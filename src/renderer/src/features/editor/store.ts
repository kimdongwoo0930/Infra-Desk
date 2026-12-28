// 연 파일의 내용과 저장 상태. 화면의 메모리에만 있고, 탭을 닫으면 버린다. 연결이 끊겨도 읽은 것과 고친 것은 남는다
import { create } from 'zustand'
import type { OpenedFile } from '../../../../shared/models'
import { api } from '../../api'
import { statusOf } from '../../lib/status'
import { useData } from '../../stores/data'
import { loginOf } from '../../stores/files'
import { notify } from '../../stores/notices'
import { askOpen, onUnlocked } from '../sudo/ask'
import { buffers, dropBuffer, moveBuffer } from './buffers'

export interface Doc {
  loading: boolean
  file?: OpenedFile
  error?: string
  /** 실패의 종류 */
  code?: string
  /** 다시 읽을 때마다 오른다 */
  revision?: number
  /** 저장 안 한 고친 내용이 있다 */
  dirty?: boolean
  saving?: boolean
  reloading?: boolean
  /** 연 뒤에 서버에서 바뀌었거나 없어졌다 */
  stale?: 'changed' | 'gone'
  /** 저장이 끝났는지 모르는 것. 다시 연결되면 확인한다 */
  unsure?: { text: string; version: number }
}

export const useDocs = create<{ docs: Record<string, Doc> }>()(() => ({ docs: {} }))

export const docKey = (serverId: string, path: string): string => `${serverId}\0${path}`

/** 마지막으로 읽은 것의 번호. 닫았거나 다시 읽은 뒤에 온 답은 버린다 */
const latest = new Map<string, number>()
let asked = 0

/** 굴린 자리와 커서. 내용과 같이 버린다 */
export const viewStates = new Map<string, { state: unknown; atEnd: boolean; revision: number }>()

/** 읽기를 청한 뒤로 서버의 연결이 끊긴 적이 있는 것. 끊겨서 실패했으면 다시 연결됐을 때 한 번 읽는다 */
const dropped = new Set<string>()

const connected = (serverId: string): boolean => statusOf(useData.getState().statuses, serverId) === 'connected'

function readAgain(serverId: string, path: string): void {
  const key = docKey(serverId, path)
  // 말없이 끊긴 것은 main이 그냥 failed로 안다. 그사이 상태가 끊겼었으면 같이 본다
  const code = useDocs.getState().docs[key]?.code
  if (!dropped.has(key) || (code !== 'disconnected' && code !== 'failed') || !connected(serverId)) return
  void loadDoc(serverId, path)
}

const setDoc = (key: string, doc: Doc): void => useDocs.setState((s) => ({ docs: { ...s.docs, [key]: doc } }))

/** 버린 문서는 되살리지 않는다 */
export function patchDoc(key: string, patch: Partial<Doc>): void {
  const doc = useDocs.getState().docs[key]
  if (doc) setDoc(key, { ...doc, ...patch })
}

/** 편집기의 글이 바뀔 때마다 */
export function touched(key: string): void {
  const dirty = buffers.get(key)?.isDirty() ?? false
  if (Boolean(useDocs.getState().docs[key]?.dirty) !== dirty) patchDoc(key, { dirty })
}

/** 열어 둔 것은 둔 채로 서버에서 다시 읽는다. 고친 내용은 버려진다(묻는 것은 부르는 쪽) */
export async function reloadDoc(serverId: string, path: string): Promise<void> {
  const key = docKey(serverId, path)
  const doc = useDocs.getState().docs[key]
  if (!doc?.file || doc.reloading || doc.saving) return
  const mine = ++asked
  latest.set(key, mine)
  patchDoc(key, { reloading: true })
  let result = await api.files.read(serverId, path)
  if (latest.get(key) !== mine) return
  // 사용자가 다시 읽겠다고 한 것이라 바로 묻는다
  if (!result.ok && result.code === 'need-admin' && (await askOpen(serverId, path))) {
    if (latest.get(key) !== mine) return
    result = await api.files.read(serverId, path)
    if (latest.get(key) !== mine) return
  }
  if (result.ok) {
    patchDoc(key, { reloading: false, file: result.value, revision: (doc.revision ?? 0) + 1, dirty: false, stale: undefined, unsure: undefined })
  } else if (result.code === 'not-found') {
    patchDoc(key, { reloading: false, stale: 'gone' })
  } else {
    patchDoc(key, { reloading: false })
    notify({ tag: `read:${key}`, tone: 'warning', title: result.message })
  }
}

/** 여는 중에 화면이 멈췄을 수 있어 저절로 읽지 않는 것 */
export const useHeld = create<{ held: string[] }>()(() => ({ held: [] }))

export const holdDocs = (keys: string[]): void => useHeld.setState({ held: keys })

export const openHeld = (key: string): void => useHeld.setState((s) => ({ held: s.held.filter((other) => other !== key) }))

/** 그리기 시작해서 아직 살아 있는 것을 못 본 것 */
const marked = new Set<string>()

export function markOpening(key: string, on: boolean): void {
  if (marked.has(key) === on) return
  if (on) marked.add(key)
  else marked.delete(key)
  void api.screen.opening(key, on).catch(() => {})
}

// 평소처럼 창을 닫거나 끄는 것은 멈춘 것이 아니다. 멈췄거나 죽은 화면은 여기를 지나지 않는다
globalThis.window?.addEventListener?.('pagehide', () => {
  for (const key of [...marked]) markOpening(key, false)
})

/** 이 서버에서 저장 안 한 파일의 수 */
export function unsavedCount(serverId: string): number {
  return Object.entries(useDocs.getState().docs).filter(([key, doc]) => doc.dirty && key.startsWith(`${serverId}\0`)).length
}

export async function loadDoc(serverId: string, path: string): Promise<void> {
  const key = docKey(serverId, path)
  if (useDocs.getState().docs[key]?.loading) return
  const mine = ++asked
  latest.set(key, mine)
  dropped.delete(key)
  setDoc(key, { loading: true })
  const result = await api.files.read(serverId, path)
  if (latest.get(key) !== mine) return
  setDoc(key, result.ok ? { loading: false, file: result.value } : { loading: false, error: result.message, code: result.code })
  // 실패가 늦게 와서 이미 다시 연결됐을 수 있다
  readAgain(serverId, path)
}

/** 이름이 바뀌어 옮긴 문서. 그때 닫히는 편집기가 새 자리에 커서를 적는다 */
const movedTo = new Map<string, string>()

export function keyNow(key: string): string {
  const next = movedTo.get(key)
  movedTo.delete(key)
  return next ?? key
}

/** 이름이 바뀌었다. 저장 안 한 글, 실행 취소, 커서를 새 경로로 옮긴다. real은 링크를 거친 진짜 경로에 쓴다 */
export function moveDocs(serverId: string, map: (path: string) => string, real: (path: string) => string): void {
  const prefix = `${serverId}\0`
  const docs: Record<string, Doc> = {}
  for (const [key, doc] of Object.entries(useDocs.getState().docs)) {
    if (!key.startsWith(prefix)) {
      docs[key] = doc
      continue
    }
    const next = docKey(serverId, map(key.slice(prefix.length)))
    const realPath = doc.file?.realPath
    const moved = realPath && real(realPath) !== realPath ? { ...doc, file: { ...doc.file!, realPath: real(realPath) } } : doc
    if (next === key) {
      docs[key] = moved
      continue
    }
    // 읽는 중이던 것은 옛 경로로 물었다. 버리면 탭이 새 경로로 다시 읽는다
    if (doc.loading) {
      latest.delete(key)
      continue
    }
    docs[next] = moved
    moveBuffer(key, next)
    movedTo.set(key, next)
    setTimeout(() => movedTo.delete(key))
    const view = viewStates.get(key)
    viewStates.delete(key)
    if (view) viewStates.set(next, view)
    latest.delete(key)
    if (dropped.delete(key)) dropped.add(next)
  }
  useDocs.setState({ docs })
  // 저절로 읽지 않기로 한 것은 새 이름으로도
  useHeld.setState((s) => ({ held: s.held.map((key) => (key.startsWith(prefix) ? docKey(serverId, map(key.slice(prefix.length))) : key)) }))
}

export function dropDoc(serverId: string, path: string): void {
  const key = docKey(serverId, path)
  latest.delete(key)
  dropped.delete(key)
  viewStates.delete(key)
  dropBuffer(key)
  useDocs.setState((s) => {
    const { [key]: _gone, ...docs } = s.docs
    return { docs }
  })
  void api.files.drop(serverId, path).catch(() => {})
}

onUnlocked((serverId) => {
  for (const [key, doc] of Object.entries(useDocs.getState().docs)) {
    if (doc.code === 'need-admin' && key.startsWith(`${serverId}\0`)) void loadDoc(serverId, key.slice(serverId.length + 1))
  }
})

// 로그인에 쓰는 것이 바뀌면 다른 곳의 파일일 수 있다. 버리고 볼 때 다시 읽는다
useData.subscribe((data, before) => {
  if (!data.loaded || data.servers === before.servers) return
  const now = new Map(data.servers.map((s) => [s.id, loginOf(s)]))
  for (const server of before.servers) {
    if (now.get(server.id) === loginOf(server)) continue
    for (const key of Object.keys(useDocs.getState().docs)) {
      if (key.startsWith(`${server.id}\0`)) dropDoc(server.id, key.slice(server.id.length + 1))
    }
  }
})

useData.subscribe((data, before) => {
  if (data.statuses === before.statuses) return
  for (const key of Object.keys(useDocs.getState().docs)) {
    const at = key.indexOf('\0')
    const serverId = key.slice(0, at)
    const now = statusOf(data.statuses, serverId)
    if (now === statusOf(before.statuses, serverId)) continue
    if (now !== 'connected') dropped.add(key)
    else readAgain(serverId, key.slice(at + 1))
  }
})

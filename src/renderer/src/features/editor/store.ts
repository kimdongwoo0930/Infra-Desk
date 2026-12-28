// 연 파일의 내용. 화면의 메모리에만 있고, 탭을 닫으면 버린다. 연결이 끊겨도 읽은 것은 남는다
import { create } from 'zustand'
import type { OpenedFile } from '../../../../shared/models'
import { api } from '../../api'
import { statusOf } from '../../lib/status'
import { useData } from '../../stores/data'
import { loginOf } from '../../stores/files'

export interface Doc {
  loading: boolean
  file?: OpenedFile
  error?: string
  /** 실패의 종류 */
  code?: string
}

export const useDocs = create<{ docs: Record<string, Doc> }>()(() => ({ docs: {} }))

export const docKey = (serverId: string, path: string): string => `${serverId}\0${path}`

/** 마지막으로 읽은 것의 번호. 닫았거나 다시 읽은 뒤에 온 답은 버린다 */
const latest = new Map<string, number>()
let asked = 0

/** 굴린 자리와 커서. 내용과 같이 버린다 */
export const viewStates = new Map<string, unknown>()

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

export function dropDoc(serverId: string, path: string): void {
  const key = docKey(serverId, path)
  latest.delete(key)
  dropped.delete(key)
  viewStates.delete(key)
  useDocs.setState((s) => {
    const { [key]: _gone, ...docs } = s.docs
    return { docs }
  })
  void api.files.drop(serverId, path).catch(() => {})
}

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

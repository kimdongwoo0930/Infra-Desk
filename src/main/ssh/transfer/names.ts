// 훑은 것과 받는 쪽 폴더를 견줘 같은 이름을 찾고, 답을 받아 만들 폴더와 파일의 차례로 바꾼다. 다운로드와 업로드가 같이 쓴다
import type { Stamp } from '../../../shared/rules/changed'
import type { NameAnswer, SameName, Skipped } from '../../../shared/models/transfer'
import { freeLocalName } from '../../../shared/rules/localName'
import type { Taken } from '../../localFiles/partFile'
import { transferPlanSliceMs } from '../../config/transfer'
import { FileError } from '../files/list'
import { limited } from './limit'

/** 옮길 것 하나. 폴더는 그 안까지 */
export interface Node<N> {
  kind: 'file' | 'dir'
  size: number
  /** ms. 0이면 모른다 */
  modifiedAt: number
  skipped?: Skipped
  children: N[]
}

/** 받는 쪽에 이미 있는 것. name은 거기 적힌 그대로의 이름 */
export interface Existing {
  name: string
  kind: 'file' | 'dir' | 'other'
}

/** 받는 쪽(이 PC의 폴더나 서버의 폴더) */
export interface Place<N> {
  /** 폴더 안의 것. 열쇠는 key(이름). names는 지금 넣으려는 이름들이다 */
  entries(folder: string, names: string[]): Promise<Map<string, Existing>>
  join(folder: string, name: string): string
  /** 같은 이름 창에 보일 크기와 때 */
  info(folder: string, name: string): Promise<{ size: number; modifiedAt: number }>
  /** 거기서 쓸 이름 */
  name(node: N): string
  /** 겹치는지 견줄 때의 모습 */
  key(name: string): string
  /** 같은 이름 창에 적은 이름을 그대로 쓸 수 없으면 까닭 */
  refused(typed: string): { name: string } | { message: string }
}

export interface Planned<N> {
  source: N
  /** 받는 쪽에서 쓸 이름 */
  name: string
  /** 고른 것끼리 겹쳐서 번호를 붙였다. 또 겹치면 다음 번호 */
  numbered: boolean
  /** 받는 폴더에 이미 있는 것 */
  there?: Existing
  /** 같은 이름 창에 보이는, 받는 쪽 것의 크기와 때 */
  seen?: Stamp
  /** 물어야 하면 그 번호 */
  key?: number
  /** 물어야 할 때 그 이름이 있는 받는 쪽의 폴더 */
  folder?: string
  children: Planned<N>[]
}

/** 오래 도는 셈 사이에 부른다. main이 다른 일(화면의 요청)도 하게 가끔 쉰다 */
function pacer(): () => Promise<void> | undefined {
  let since = performance.now()
  return () => {
    if (performance.now() - since < transferPlanSliceMs) return undefined
    return new Promise((resolve) =>
      setImmediate(() => {
        since = performance.now()
        resolve()
      })
    )
  }
}

/** ahead: 먼 쪽(서버)이면 합칠 폴더들을 먼저 나란히 읽어 둔다. 답의 번호와 차례는 아래에서 하나씩 정한다 */
export async function planNames<N extends Node<N>>(root: string, roots: N[], place: Place<N>, ahead?: { parallel: number; signal: AbortSignal }): Promise<{ planned: Planned<N>[]; same: SameName[] }> {
  const same: SameName[] = []
  const breathe = pacer()
  const listed = new Map<string, Map<string, Existing>>()

  if (ahead) {
    const reading = limited(ahead.parallel)
    let failed = false
    const walk = async (nodes: N[], folder: string): Promise<void> => {
      const names = nodes.map((node) => place.name(node))
      const there = await reading(async () => {
        if (ahead.signal.aborted || failed) throw new FileError('cancelled')
        return place.entries(folder, names).catch((error: unknown) => {
          failed = true
          throw error
        })
      })
      listed.set(folder, there)
      await Promise.all(
        nodes.map((node, index) => {
          const existing = node.kind === 'dir' ? there.get(place.key(names[index]!)) : undefined
          return existing?.kind === 'dir' ? walk(node.children, place.join(folder, existing.name)) : undefined
        })
      )
    }
    await walk(roots, root)
  }

  /** folder: 겹칠 수 있는 이미 있는 폴더 */
  async function level(nodes: N[], folder: string | undefined, path: string, within: number | undefined, top: boolean): Promise<Planned<N>[]> {
    const names: string[] = []
    const keys: string[] = []
    for (const node of nodes) {
      await breathe()
      names.push(place.name(node))
      keys.push(place.key(names[names.length - 1]!))
    }
    const there = folder === undefined ? new Map<string, Existing>() : (listed.get(folder) ?? (await place.entries(folder, names)))
    // 번호를 붙인 이름이 뒤의 것의 원래 이름을 가로채지 않게 먼저 모두 적어 둔다
    const taken = new Set([...there.keys(), ...keys])
    const numbers = new Map<string, number>()
    const free = (name: string, isFolder: boolean): string => freeLocalName(name, taken, isFolder, place.key, numbers)
    const used = new Set<string>()
    const out: Planned<N>[] = []
    for (const [index, source] of nodes.entries()) {
      await breathe()
      let name = names[index]!
      let key = keys[index]!
      const twin = used.has(key)
      if (twin) {
        name = free(name, source.kind === 'dir')
        key = place.key(name)
      }
      used.add(key)
      taken.add(key)
      const planned: Planned<N> = { source, name, numbered: twin, children: [] }
      const existing = there.get(key)
      let under = within
      if (existing) {
        planned.there = existing
        const both = source.kind === 'dir' && existing.kind === 'dir'
        // 합치는 폴더 안의 폴더끼리는 묻지 않고 합친다
        if (!both || top) {
          const ask = same.length
          const info = await place.info(folder!, existing.name)
          planned.seen = info
          planned.key = ask
          planned.folder = folder!
          same.push({
            key: ask,
            path: path + existing.name,
            name: existing.name,
            incoming: source.kind,
            existing: existing.kind,
            canMerge: both,
            canOverwrite: source.kind === 'file' && existing.kind === 'file',
            ...(within !== undefined && { within }),
            suggested: free(name, source.kind === 'dir'),
            there: info,
            coming: { size: source.size, modifiedAt: source.modifiedAt }
          })
          if (both) under = ask
        }
      }
      if (source.kind === 'dir') {
        const inner = existing?.kind === 'dir' ? place.join(folder!, existing.name) : undefined
        planned.children = await level(source.children, inner, `${path}${existing?.name ?? name}/`, under, false)
      }
      out.push(planned)
    }
    return out
  }

  return { planned: await level(roots, root, '', undefined, true), same }
}

/** 같은 이름 창에서 적은 새 이름. 못 쓰거나 이미 있으면 까닭, 쓸 수 있으면 null */
export async function checkRename<N>(planned: Planned<N>[], key: number, typed: string, place: Place<N>): Promise<string | null> {
  const find = (nodes: Planned<N>[]): Planned<N> | undefined => {
    for (const node of nodes) {
      const found = node.key === key ? node : find(node.children)
      if (found) return found
    }
    return undefined
  }
  const node = find(planned)
  if (!node) return '다시 골라 주세요'
  const checked = place.refused(typed)
  if ('message' in checked) return checked.message
  return (await place.entries(node.folder!, [checked.name])).has(place.key(checked.name)) ? '이미 있는 이름이에요' : null
}

export interface FolderJob<N> {
  source: N
  parent?: FolderJob<N>
  name: string
  mode: Taken | 'merge'
  /** 만든 뒤 */
  path?: string
}

export interface FileJob<N> {
  source: N
  folder?: FolderJob<N>
  name: string
  mode: Taken | 'overwrite'
  /** 덮어쓰기로 답한 파일의, 답할 때의 크기와 때. 덮기 직전에 다르면 덮지 않는다 */
  replaces?: Stamp
}

/** 줄(고른 것 하나) 아래에서의 파일의 자리. 고른 것이 파일이면 그 이름 */
export function whereOf<N>(item: Item<N>, index: number): string {
  const file = item.files[index]!
  const parts = [file.name]
  for (let folder = file.folder; folder?.parent; folder = folder.parent) parts.unshift(folder.name)
  return parts.join('/')
}

export interface Item<N> {
  name: string
  isFolder: boolean
  skipped?: Skipped
  /** 부모가 앞에 온다 */
  folders: FolderJob<N>[]
  files: FileJob<N>[]
}

export type Resolved<N> = { ok: true; items: Item<N>[] } | { ok: false; code: 'need-answer' | 'invalid-name' | 'invalid-request' }

class Refused extends Error {
  readonly code: 'need-answer' | 'invalid-name' | 'invalid-request'
  constructor(code: Refused['code']) {
    super(code)
    this.code = code
  }
}

export function resolveAnswers<N extends Node<N>>(planned: Planned<N>[], answers: NameAnswer[], place: Place<N>): Resolved<N> {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]))

  function add(item: Item<N>, node: Planned<N>, parent: FolderJob<N> | undefined, merging: boolean): void {
    let name = node.name
    let mode: Taken | 'overwrite' | 'merge' = node.numbered ? 'next' : 'fail'
    let inside = false
    if (node.there && merging) {
      name = node.there.name
      if (node.key === undefined) {
        mode = 'merge'
        inside = true
      } else {
        const answer = byKey.get(node.key)
        if (!answer) throw new Refused('need-answer')
        if (answer.do === 'skip') return
        if (answer.do === 'merge') {
          if (node.source.kind !== 'dir' || node.there.kind !== 'dir') throw new Refused('invalid-request')
          mode = 'merge'
          inside = true
        } else if (answer.do === 'overwrite') {
          if (node.source.kind !== 'file' || node.there.kind !== 'file') throw new Refused('invalid-request')
          mode = 'overwrite'
        } else if (answer.do === 'rename') {
          // 새 이름은 이름 하나이고 이 PC에서 그대로 쓸 수 있어야 한다
          const checked = place.refused(answer.name)
          if ('message' in checked) throw new Refused('invalid-name')
          name = checked.name
          mode = 'next'
        } else throw new Refused('invalid-request')
      }
    }
    if (node.source.kind === 'file') {
      item.files.push({ source: node.source, folder: parent, name, mode: mode as FileJob<N>['mode'], ...(mode === 'overwrite' && { replaces: node.seen }) })
      return
    }
    const folder: FolderJob<N> = { source: node.source, parent, name, mode: mode as FolderJob<N>['mode'] }
    item.folders.push(folder)
    for (const child of node.children) add(item, child, folder, inside)
  }

  try {
    const items: Item<N>[] = []
    for (const node of planned) {
      const item: Item<N> = { name: '', isFolder: node.source.kind === 'dir', ...(node.source.skipped && { skipped: node.source.skipped }), folders: [], files: [] }
      add(item, node, undefined, true)
      const top = item.folders[0] ?? item.files[0]
      if (!top) continue
      item.name = top.name
      items.push(item)
    }
    return { ok: true, items }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code }
    throw error
  }
}

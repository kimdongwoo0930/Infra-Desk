// 훑은 것과 받는 폴더를 견줘 같은 이름을 찾고, 답을 받아 만들 폴더와 받을 파일의 차례로 바꾼다
import { join } from 'node:path'
import type { NameAnswer, SameName } from '../../../shared/models/transfer'
import { computerName, type Os } from '../../../shared/config/os'
import { checkFileName } from '../../../shared/rules/fileName'
import { freeLocalName, localKey, localName } from '../../../shared/rules/localName'
import { entriesIn, infoOf, type Existing } from '../../localFiles/downloadFolder'
import type { Taken } from '../../localFiles/partFile'
import type { RemoteNode } from './scan'

export interface Planned {
  remote: RemoteNode
  /** 이 PC에서 쓸 이름 */
  name: string
  /** 고른 것끼리 겹쳐서 번호를 붙였다. 또 겹치면 다음 번호 */
  numbered: boolean
  /** 받는 폴더에 이미 있는 것 */
  there?: Existing
  /** 물어야 하면 그 번호 */
  key?: number
  /** 물어야 할 때 그 이름이 있는 이 PC의 폴더 */
  folder?: string
  children: Planned[]
}

export async function planNames(root: string, roots: RemoteNode[], os: Os): Promise<{ planned: Planned[]; same: SameName[] }> {
  const same: SameName[] = []

  /** folder: 겹칠 수 있는 이미 있는 폴더 */
  async function level(nodes: RemoteNode[], folder: string | undefined, path: string, within: number | undefined, top: boolean): Promise<Planned[]> {
    const there = folder === undefined ? new Map<string, Existing>() : await entriesIn(folder)
    const names = nodes.map((node) => localName(node.name, os))
    // 번호를 붙인 이름이 뒤의 것의 원래 이름을 가로채지 않게 먼저 모두 적어 둔다
    const taken = new Set([...there.keys(), ...names.map(localKey)])
    const used = new Set<string>()
    const out: Planned[] = []
    for (const [index, remote] of nodes.entries()) {
      let name = names[index]!
      const twin = used.has(localKey(name))
      if (twin) name = freeLocalName(name, taken, remote.kind === 'dir')
      used.add(localKey(name))
      taken.add(localKey(name))
      const planned: Planned = { remote, name, numbered: twin, children: [] }
      const existing = there.get(localKey(name))
      let under = within
      if (existing) {
        planned.there = existing
        const both = remote.kind === 'dir' && existing.kind === 'dir'
        // 합치는 폴더 안의 폴더끼리는 묻지 않고 합친다
        if (!both || top) {
          const key = same.length
          planned.key = key
          planned.folder = folder!
          same.push({
            key,
            path: path + existing.name,
            name: existing.name,
            incoming: remote.kind,
            existing: existing.kind,
            canMerge: both,
            canOverwrite: remote.kind === 'file' && existing.kind === 'file',
            ...(within !== undefined && { within }),
            suggested: freeLocalName(name, taken, remote.kind === 'dir'),
            there: await infoOf(folder!, existing.name),
            coming: { size: remote.size, modifiedAt: remote.modifiedAt }
          })
          if (both) under = key
        }
      }
      if (remote.kind === 'dir') {
        const inner = existing?.kind === 'dir' ? join(folder!, existing.name) : undefined
        planned.children = await level(remote.children, inner, `${path}${existing?.name ?? name}/`, under, false)
      }
      out.push(planned)
    }
    return out
  }

  return { planned: await level(roots, root, '', undefined, true), same }
}

/** 그대로 쓸 수 있는 이름이 아니면 까닭 */
function refused(typed: string, os: Os): { name: string } | { message: string } {
  const checked = checkFileName(typed)
  if (!checked.ok) return { message: checked.message }
  if (localName(checked.name, os) !== checked.name) return { message: `이 ${computerName(os)}에서 쓸 수 없는 이름이에요` }
  return { name: checked.name }
}

/** 같은 이름 창에서 적은 새 이름. 못 쓰거나 이미 있으면 까닭, 쓸 수 있으면 null */
export async function checkRename(planned: Planned[], key: number, typed: string, os: Os): Promise<string | null> {
  const find = (nodes: Planned[]): Planned | undefined => {
    for (const node of nodes) {
      const found = node.key === key ? node : find(node.children)
      if (found) return found
    }
    return undefined
  }
  const node = find(planned)
  if (!node) return '다시 골라 주세요'
  const checked = refused(typed, os)
  if ('message' in checked) return checked.message
  return (await entriesIn(node.folder!)).has(localKey(checked.name)) ? '이미 있는 이름이에요' : null
}

export interface FolderJob {
  parent?: FolderJob
  name: string
  mode: Taken | 'merge'
  /** 만든 뒤 */
  path?: string
}

export interface FileJob {
  remote: RemoteNode
  folder?: FolderJob
  name: string
  mode: Taken | 'overwrite'
}

export interface Item {
  name: string
  isFolder: boolean
  skipped?: RemoteNode['skipped']
  /** 부모가 앞에 온다 */
  folders: FolderJob[]
  files: FileJob[]
}

export type Resolved = { ok: true; items: Item[] } | { ok: false; code: 'need-answer' | 'invalid-name' | 'invalid-request' }

class Refused extends Error {
  readonly code: 'need-answer' | 'invalid-name' | 'invalid-request'
  constructor(code: Refused['code']) {
    super(code)
    this.code = code
  }
}

export function resolveAnswers(planned: Planned[], answers: NameAnswer[], os: Os): Resolved {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]))

  function add(item: Item, node: Planned, parent: FolderJob | undefined, merging: boolean): void {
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
          if (node.remote.kind !== 'dir' || node.there.kind !== 'dir') throw new Refused('invalid-request')
          mode = 'merge'
          inside = true
        } else if (answer.do === 'overwrite') {
          if (node.remote.kind !== 'file' || node.there.kind !== 'file') throw new Refused('invalid-request')
          mode = 'overwrite'
        } else if (answer.do === 'rename') {
          // 새 이름은 이름 하나이고 이 PC에서 그대로 쓸 수 있어야 한다
          const checked = refused(answer.name, os)
          if ('message' in checked) throw new Refused('invalid-name')
          name = checked.name
          mode = 'next'
        } else throw new Refused('invalid-request')
      }
    }
    if (node.remote.kind === 'file') {
      item.files.push({ remote: node.remote, folder: parent, name, mode: mode as FileJob['mode'] })
      return
    }
    const folder: FolderJob = { parent, name, mode: mode as FolderJob['mode'] }
    item.folders.push(folder)
    for (const child of node.children) add(item, child, folder, inside)
  }

  try {
    const items: Item[] = []
    for (const node of planned) {
      const item: Item = { name: '', isFolder: node.remote.kind === 'dir', ...(node.remote.skipped && { skipped: node.remote.skipped }), folders: [], files: [] }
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

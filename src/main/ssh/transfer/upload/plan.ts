// 올리는 줄의 계획을 적고 읽는다. 읽은 것은 경로와 임시 이름의 모양까지 본다
import { isAbsolute } from 'node:path'
import { isCleanPath } from '../../../../shared/rules/path'
import type { Bound } from '../../files/bound'
import { isTempPath } from '../../files/save'
import { isCount, isName, isRecord, isText, type Raw } from '../resume/check'
import type { Partial as Kept } from '../resume/ledger'
import type { Item } from '../names'
import type { NodeCodec } from '../resume/planFile'
import type { Unsure } from './overwrite'
import type { LocalNode } from './scan'

/** 디스크에 적어 두고 줄의 일을 다시 만드는 것 */
export interface UploadPlan {
  direction: 'upload'
  /** 올릴 폴더의 진짜 경로 */
  root: string
  /** 화면이 고른 경로 */
  folder: string
  item: Item<LocalNode>
  bound: Bound
}

const isLocal = (path: unknown): path is string => isText(path) && isAbsolute(path)

export const localNode: NodeCodec<LocalNode> = {
  write: ({ name, path, kind, size, modifiedAt, mode, follow, within }) => ({ name, path, kind, size, modifiedAt, mode, follow, within }),
  read(raw) {
    const { name, path, kind, size, modifiedAt, mode, follow, within } = raw
    if (!isName(name) || !isLocal(path) || (kind !== 'file' && kind !== 'dir') || !isCount(size) || !isCount(modifiedAt) || !isCount(mode) || typeof follow !== 'boolean') return undefined
    if (within !== undefined && !isLocal(within)) return undefined
    return { name, path, kind, size, modifiedAt, mode, follow, ...(within !== undefined && { within }), children: [] }
  }
}

export const under = (root: string, path: unknown): path is string => isCleanPath(path) && path.startsWith(root === '/' ? '/' : `${root}/`)

export function uploadHead(head: Raw): { root: string; folder: string; bound: Bound } | undefined {
  const { root, folder, address, fingerprint } = head
  // 주소는 host, port, user를 \0으로 잇는다
  if (!isCleanPath(root) || !isCleanPath(folder) || typeof address !== 'string' || address.length > 1024) return undefined
  if (fingerprint !== undefined && !isText(fingerprint, 256)) return undefined
  return { root, folder, bound: { address, fingerprint } }
}

/** 올릴 폴더 안의 우리 임시 이름이어야 한다. ''는 임시 파일이 없는 것 */
export const uploadTemp = (root: string, partial: Kept): boolean =>
  partial.temp === '' || (under(root, partial.temp) && /\/(\.infradesk-[0-9a-f]{24}\/infradesk-|\.infradesk-)[0-9a-f]{24}$/.test(partial.temp))

/** 줄 밖의 것: 지우지 못한 임시 파일, 다 쓴 임시 폴더, 결과를 모르는 덮어쓰기 */
export interface KeptTemps {
  left: [string, [string, Bound][]][]
  spent: [string, [string, Bound][]][]
  /** 적을 때 줄이 쓰던 덮어쓰기 폴더 */
  using: [string, [string, Bound][]][]
  unsure: [string, Unsure[]][]
}

export function keptTemps(raw: Raw): KeptTemps {
  const each = <T>(value: unknown, read: (one: unknown) => T | undefined): [string, T[]][] =>
    (Array.isArray(value) ? value : []).flatMap((entry): [string, T[]][] => {
      if (!Array.isArray(entry) || !isText(entry[0], 256) || !Array.isArray(entry[1])) return []
      return [[entry[0], entry[1].map(read).filter((one): one is T => one !== undefined)]]
    })
  const temp = (pair: unknown): [string, Bound] | undefined => {
    if (!Array.isArray(pair) || !isCleanPath(pair[0]) || !isTempPath(pair[0]) || !isRecord(pair[1])) return undefined
    const { address, fingerprint, admin } = pair[1]
    if (typeof address !== 'string' || address.length > 1024 || (fingerprint !== undefined && !isText(fingerprint, 256))) return undefined
    return [pair[0], { address, fingerprint, ...(admin === true && { admin }) }]
  }
  const unsure = (one: unknown): Unsure | undefined =>
    isRecord(one) && isCleanPath(one['folder']) && isTempPath(one['folder']) && isCleanPath(one['target']) ? { folder: one['folder'], target: one['target'], ...(one['admin'] === true && { admin: true as const }) } : undefined
  return { left: each(raw['left'], temp), spent: each(raw['spent'], temp), using: each(raw['using'], temp), unsure: each(raw['unsure'], unsure) }
}

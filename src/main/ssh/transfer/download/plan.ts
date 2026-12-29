// 받는 줄의 계획을 적고 읽는다. 읽은 것은 경로와 임시 이름의 모양까지 본다
import { isAbsolute, normalize, sep } from 'node:path'
import { isServerPath } from '../../../../shared/rules/path'
import { isCount, isName, isRecord, type Raw } from '../resume/check'
import type { Partial as Kept } from '../resume/ledger'
import type { NodeCodec } from '../resume/planFile'
import type { RemoteNode } from './scan'

export const PART_NAME = /^\.infradesk-[0-9a-f]{24}\.part$/

export const remoteNode: NodeCodec<RemoteNode> = {
  write: ({ name, path, kind, size, modifiedAt, follow, mode }) => ({ name, path, kind, size, modifiedAt, follow, mode }),
  read(raw) {
    const { name, path, kind, size, modifiedAt, follow, mode } = raw
    if (!isName(name) || !isServerPath(path) || (kind !== 'file' && kind !== 'dir') || !isCount(size) || !isCount(modifiedAt)) return undefined
    if (mode !== undefined && !(isCount(mode) && mode <= 0o777)) return undefined
    return { name, path, kind, size, modifiedAt, ...(follow === true && { follow }), ...(mode !== undefined && { mode }), children: [] }
  }
}

/** root 아래의 정리된 경로 */
export const below = (root: string, path: unknown): path is string =>
  typeof path === 'string' && isAbsolute(path) && normalize(path) === path && !path.includes('\0') && path.startsWith(root.endsWith(sep) ? root : root + sep)

export const downloadRoot = (head: Raw): string | undefined => {
  const root = head['root']
  return isRecord(head) && typeof root === 'string' && isAbsolute(root) && normalize(root) === root ? root : undefined
}

/** 받는 폴더 안의 우리 임시 이름이어야 한다. ''는 임시 파일이 없는 것 */
export const downloadTemp = (root: string, partial: Kept): boolean =>
  partial.temp === '' || (below(root, partial.temp) && PART_NAME.test(partial.temp.slice(partial.temp.lastIndexOf(sep) + 1)))

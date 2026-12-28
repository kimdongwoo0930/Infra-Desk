// 서버에서 받을 것을 훑는다. 폴더 안의 링크와 특수 파일은 따라가지 않고 센다. 직접 고른 링크만 한 번 따라간다
import type { Skipped } from '../../../../shared/models/transfer'
import { isServerPath } from '../../../../shared/rules/path'
import { folderReadMaxMs } from '../../../config/serverFiles'
import { attrsOf, FileError, listFolder, whole } from '../../files/list'
import { SFTP_STATUS, SftpError, type Session } from '../../files/session'

export interface RemoteNode {
  /** 서버의 이름 */
  name: string
  path: string
  kind: 'file' | 'dir'
  size: number
  /** ms. 0이면 모른다 */
  modifiedAt: number
  /** 직접 고른 링크: 열 때 따라간다 */
  follow?: true
  /** 고른 폴더에만: 그 안에서 건너뛴 수 */
  skipped?: Skipped
  children: RemoteNode[]
}

export interface Scanned {
  roots: RemoteNode[]
  skipped: Skipped
}

export interface ScanLimits {
  entries: number
  depth: number
}

export class TooMany extends Error {}

const S_IFMT = 0o170000
export const S_IFDIR = 0o040000
export const S_IFREG = 0o100000
const S_IFLNK = 0o120000

const failureOf = (error: unknown): FileError => {
  const status = error instanceof SftpError ? error.status : undefined
  return new FileError(status === SFTP_STATUS.noSuchFile ? 'not-found' : status === SFTP_STATUS.permissionDenied ? 'permission' : 'failed')
}

export async function scan(session: Session, paths: string[], limits: ScanLimits, signal: AbortSignal): Promise<Scanned> {
  const skipped: Skipped = { links: 0, special: 0, badName: 0, denied: 0 }
  let count = 0

  async function folder(node: RemoteNode, depth: number): Promise<void> {
    if (signal.aborted) throw new FileError('cancelled')
    if (depth > limits.depth) throw new TooMany()
    const list = await listFolder(session, node.path, { entries: limits.entries - count, ms: folderReadMaxMs, links: 0 })
    // 일부만 받고 다 받은 것처럼 보이지 않게
    if (list.truncated) throw new TooMany()
    count += list.entries.length
    if (count > limits.entries) throw new TooMany()
    for (const entry of list.entries) {
      if (entry.kind === 'link') skipped.links++
      else if (entry.kind === 'other') skipped.special++
      else if (entry.unopenable || !isServerPath(entry.path)) skipped.badName++
      else {
        const child: RemoteNode = { name: entry.name, path: entry.path, kind: entry.kind, size: entry.kind === 'file' ? entry.size : 0, modifiedAt: entry.modifiedAt, children: [] }
        if (child.kind === 'dir') {
          try {
            await folder(child, depth + 1)
          } catch (error) {
            if (!(error instanceof FileError && error.kind === 'permission')) throw error
            skipped.denied++
            continue
          }
        }
        node.children.push(child)
      }
    }
  }

  const roots: RemoteNode[] = []
  for (const path of paths) {
    if (signal.aborted) throw new FileError('cancelled')
    let attrs = attrsOf(await session.lstat(path).catch((error: unknown) => Promise.reject(failureOf(error))))
    let follow = false
    if ((whole(attrs['mode'], 0xffff) & S_IFMT) === S_IFLNK) {
      follow = true
      const target = await session.stat(path).catch(() => undefined)
      if (!target) {
        if (session.dead) throw new FileError('failed')
        skipped.links++
        continue
      }
      attrs = attrsOf(target)
    }
    const type = whole(attrs['mode'], 0xffff) & S_IFMT
    if (type !== S_IFDIR && type !== S_IFREG && type !== 0) {
      skipped.special++
      continue
    }
    if (++count > limits.entries) throw new TooMany()
    const node: RemoteNode = {
      name: path.slice(path.lastIndexOf('/') + 1),
      path,
      kind: type === S_IFDIR ? 'dir' : 'file',
      size: type === S_IFDIR ? 0 : whole(attrs['size'], Number.MAX_SAFE_INTEGER),
      modifiedAt: whole(attrs['mtime'], 0xffffffff) * 1000,
      ...(follow && { follow: true as const }),
      children: []
    }
    if (node.kind === 'dir') {
      const before = { ...skipped }
      await folder(node, 1)
      const own: Skipped = { links: skipped.links - before.links, special: skipped.special - before.special, badName: skipped.badName - before.badName, denied: skipped.denied - before.denied }
      if (Object.values(own).some(Boolean)) node.skipped = own
    }
    roots.push(node)
  }
  return { roots, skipped }
}

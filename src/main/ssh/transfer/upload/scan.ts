// 이 PC에서 올릴 것을 훑는다. 폴더 안의 링크와 특수 파일은 따라가지 않고 센다. 직접 고른 링크만 한 번 따라간다.
// 서버에 쓸 이름은 NFC다. 맥에서 만든 한글 이름은 자모가 풀려 있어 그대로 올리면 리눅스에서 깨져 보인다
import { basename, join } from 'node:path'
import type { Skipped } from '../../../../shared/models/transfer'
import { fileNameInputMaxBytes } from '../../../../shared/config/limits'
import { localAttrs, localNames, SourceError } from '../../../localFiles/source'
import { FileError } from '../../files/list'
import { TooMany, type ScanLimits } from '../download/scan'

export interface LocalNode {
  /** 서버에 쓸 이름 */
  name: string
  /** 이 PC의 경로. 화면에 보내지 않는다 */
  path: string
  kind: 'file' | 'dir'
  size: number
  modifiedAt: number
  mode: number
  /** 직접 고른 링크: 열 때 따라간다 */
  follow: boolean
  /** 고른 폴더 안의 것이면 그 폴더 */
  within?: string
  /** 고른 폴더에만: 그 안에서 건너뛴 수 */
  skipped?: Skipped
  children: LocalNode[]
}

/** 위에서 고른 것의 이름을 서버에 쓸 수 없다. message는 화면에 그대로 보인다 */
export class BadName extends Error {}

/** 쓸 수 없는 까닭. 없으면 쓸 수 있다 */
const badName = (name: string): string | undefined => {
  if (/[\uFFFD\p{Cs}]/u.test(name)) return '이름에 쓸 수 없는 글자가 있어요'
  if (Buffer.byteLength(name) > fileNameInputMaxBytes) return '이름이 너무 길어요'
  return undefined
}

export async function scanLocal(paths: string[], limits: ScanLimits, signal: AbortSignal): Promise<{ roots: LocalNode[]; skipped: Skipped }> {
  const skipped: Skipped = { links: 0, special: 0, badName: 0, denied: 0 }
  let count = 0
  const stopped = (): void => {
    if (signal.aborted) throw new FileError('cancelled')
  }

  async function folder(node: LocalNode, within: string, depth: number): Promise<void> {
    stopped()
    if (depth > limits.depth) throw new TooMany()
    const names = await localNames(node.path)
    for (const real of names) {
      // Finder의 보기 설정
      if (real === '.DS_Store') continue
      stopped()
      if (++count > limits.entries) throw new TooMany()
      const name = real.normalize('NFC')
      if (badName(name)) {
        skipped.badName++
        continue
      }
      const path = join(node.path, real)
      // 그사이 없어진 것은 없는 것
      const attrs = await localAttrs(path, false).catch((error: unknown) => {
        if (error instanceof SourceError && error.kind === 'gone') return undefined
        throw error
      })
      if (!attrs) continue
      if (attrs.kind === 'link') skipped.links++
      else if (attrs.kind === 'other') skipped.special++
      else {
        const child: LocalNode = { name, path, kind: attrs.kind, size: attrs.size, modifiedAt: attrs.modifiedAt, mode: attrs.mode, follow: false, within, children: [] }
        if (child.kind === 'dir') {
          try {
            await folder(child, within, depth + 1)
          } catch (error) {
            if (!(error instanceof SourceError && error.kind === 'denied')) throw error
            skipped.denied++
            continue
          }
        }
        node.children.push(child)
      }
    }
  }

  const roots: LocalNode[] = []
  for (const path of new Set(paths)) {
    stopped()
    let attrs = await localAttrs(path, false)
    let follow = false
    if (attrs.kind === 'link') {
      follow = true
      const target = await localAttrs(path, true).catch(() => undefined)
      if (!target) {
        skipped.links++
        continue
      }
      attrs = target
    }
    if (attrs.kind !== 'file' && attrs.kind !== 'dir') {
      skipped.special++
      continue
    }
    if (++count > limits.entries) throw new TooMany()
    const name = basename(path).normalize('NFC')
    const refused = badName(name)
    if (refused) throw new BadName(`${refused}: ${name.slice(0, 40)}`)
    const node: LocalNode = { name, path, kind: attrs.kind, size: attrs.size, modifiedAt: attrs.modifiedAt, mode: attrs.mode, follow, children: [] }
    if (node.kind === 'dir') {
      const before = { ...skipped }
      await folder(node, path, 1)
      const own: Skipped = { links: skipped.links - before.links, special: skipped.special - before.special, badName: skipped.badName - before.badName, denied: skipped.denied - before.denied }
      if (Object.values(own).some(Boolean)) node.skipped = own
    }
    roots.push(node)
  }
  return { roots, skipped }
}

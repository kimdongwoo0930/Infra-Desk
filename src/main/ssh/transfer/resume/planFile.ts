// 줄의 계획(고른 것 하나의 폴더와 파일 목록)을 한 줄에 하나씩 적고 읽는다. 시작할 때 한 번만 적는다.
// 5만 개여도 main을 붙잡지 않게 나눠서 한다. 방향을 모른다: 서버·이 PC의 것은 node가 안다
import { setImmediate as yielded } from 'node:timers/promises'
import type { Stamp } from '../../../../shared/rules/changed'
import type { FileJob, FolderJob, Item } from '../names'
import { isCount, isName, isRecord, stamp, type Raw } from './check'

/** 한 번에 다루는 줄 수 */
const BATCH = 1000

export interface NodeCodec<N> {
  write(node: N): object
  /** 모양이나 경로가 이상하면 undefined */
  read(raw: Raw): N | undefined
}

/** head는 방향마다의 것(첫 줄). write는 덩어리를 차례로 받는다 */
export async function writePlan<N>(head: object, item: Item<N>, node: NodeCodec<N>, write: (chunk: string) => Promise<unknown>): Promise<void> {
  const at = new Map(item.folders.map((folder, n) => [folder, n]))
  const { folders, files, ...top } = item
  await write(`${JSON.stringify({ ...head, item: top, folders: folders.length, files: files.length })}\n`)
  const lines = (from: number): string => {
    let text = ''
    for (let n = from; n < Math.min(from + BATCH, folders.length + files.length); n++) {
      if (n < folders.length) {
        const { source, parent, name, mode } = folders[n]!
        text += `${JSON.stringify({ name, mode, ...(parent && { parent: at.get(parent) }), source: node.write(source) })}\n`
      } else {
        const { source, folder, name, mode, replaces } = files[n - folders.length]!
        text += `${JSON.stringify({ name, mode, ...(folder && { folder: at.get(folder) }), ...(replaces && { replaces }), source: node.write(source) })}\n`
      }
    }
    return text
  }
  for (let from = 0; from < folders.length + files.length; from += BATCH) {
    await write(lines(from))
    await yielded()
  }
}

/** head: 첫 줄의 객체. 하나라도 이상하면 undefined */
export async function readPlan<N>(text: string, node: NodeCodec<N>): Promise<{ head: Raw; item: Item<N> } | undefined> {
  let from = 0
  const next = (): Raw | undefined => {
    const end = text.indexOf('\n', from)
    if (end < 0) return undefined
    const line = text.slice(from, end)
    from = end + 1
    try {
      const value: unknown = JSON.parse(line)
      return isRecord(value) ? value : undefined
    } catch {
      return undefined
    }
  }
  const head = next()
  const top = head?.['item']
  if (!head || !isRecord(top) || !isName(top['name']) || !isCount(head['folders']) || !isCount(head['files'])) return undefined
  const skipped = top['skipped']
  const item: Item<N> = {
    name: top['name'],
    isFolder: top['isFolder'] === true,
    ...(isRecord(skipped) && ['links', 'special', 'badName', 'denied'].every((key) => isCount(skipped[key])) && { skipped: skipped as unknown as NonNullable<Item<N>['skipped']> }),
    folders: [],
    files: []
  }
  const total = head['folders'] + head['files']
  for (let n = 0; n < total; n++) {
    if (n % BATCH === 0) await yielded()
    const raw = next()
    const source = raw && isRecord(raw['source']) ? node.read(raw['source']) : undefined
    if (!raw || source === undefined || !isName(raw['name'])) return undefined
    const isFolder: boolean = n < (head['folders'] as number)
    const { mode } = raw
    if (mode !== 'fail' && mode !== 'next' && mode !== (isFolder ? 'merge' : 'overwrite')) return undefined
    const above = raw[isFolder ? 'parent' : 'folder']
    let parent: FolderJob<N> | undefined
    // 부모는 앞에 온 것만
    if (above !== undefined && !(isCount(above) && (parent = item.folders[above]))) return undefined
    if (isFolder) item.folders.push({ source, ...(parent && { parent }), name: raw['name'], mode: mode as FolderJob<N>['mode'] })
    else {
      let replaces: Stamp | undefined
      if (raw['replaces'] !== undefined && !(replaces = stamp(raw['replaces']))) return undefined
      item.files.push({ source, ...(parent && { folder: parent }), name: raw['name'], mode: mode as FileJob<N>['mode'], ...(replaces && { replaces }) })
    }
  }
  return from === text.length ? { head, item } : undefined
}

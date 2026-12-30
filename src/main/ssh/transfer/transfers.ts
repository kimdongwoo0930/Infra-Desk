// 전송의 차림: 목록(queue.ts)에 방향마다의 훑기를 붙인다. Electron을 가져오지 않는다
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Result } from '../../../shared/models/result'
import type { DownloadLook } from '../../../shared/models/transfer'
import { fail } from '../../../shared/rules/serverRules'
import { createDownloads, removeKeptPart, type DownloadOptions, type DownloadPlan } from './download'
import { below, downloadRoot, downloadTemp, remoteNode } from './download/plan'
import { createQueue, type QueueOptions, type Work } from './queue'
import { readPlan, writePlan } from './resume/planFile'
import { createStore, type Restored } from './resume/store'
import { adminHands } from './hands'
import { createUploads, type UploadOptions, type UploadPlan } from './upload'
import { keptTemps, localNode, under, uploadHead, uploadTemp } from './upload/plan'
import { transferRemoveTidyMs } from '../../config/transfer'

export interface TransfersOptions extends Omit<QueueOptions, 'tidy' | 'dirty' | 'drained'>, Omit<DownloadOptions, 'data' | 'use' | 'keepParts'>, Omit<UploadOptions, 'data' | 'use' | 'useOpen' | 'recorded'> {
  /** 시험에서 작은 값을 쓴다 */
  removeTidyMs?: number
  /** 못 끝낸 것을 적어 두는 데이터 폴더. 없으면 적지 않고, 끄면 이어 할 수 없다 */
  dataDir?: string
  saveMs?: number
}

const writeWork = (work: Work, write: (chunk: string) => Promise<unknown>): Promise<void> => {
  const plan = work.plan as DownloadPlan | UploadPlan
  if (plan.direction === 'download') return writePlan({ root: plan.root }, plan.item, remoteNode, write)
  return writePlan({ root: plan.root, folder: plan.folder, ...plan.bound }, plan.item, localNode, write)
}

export function createTransfers(options: TransfersOptions) {
  let uploads: ReturnType<typeof createUploads> | undefined
  const store =
    options.dataDir === undefined
      ? undefined
      : createStore({
          dir: join(options.dataDir, 'transfers'),
          writePlan: writeWork,
          saveMs: options.saveMs,
          snapshot: () => ({ lines: queue.saved(), extras: { ...uploads!.kept(), parts: downloads.parts() } })
        })
  const queue = createQueue({ ...options, tidy: (server, session, connection, root) => uploads!.tidy(server, session, connection, root), dirty: (soon) => store?.changed(soon), drained: (serverId) => sweepLater(serverId) })
  const downloads = createDownloads({ ...options, use: queue.use, keepParts: store !== undefined })
  const up = (uploads = createUploads({ ...options, use: queue.use, useOpen: queue.useOpen, recorded: () => store?.flush() ?? Promise.resolve() }))
  const { revealPath, reveal, use, useOpen, useOnline, closeAll, look, stopServerLines, start, restore, saved, cancel, cancelAll, connected, ...rest } = queue

  /** 그 서버에 남긴 것이 있고 연결돼 있으면 지금 치운다. 아니면 다음 전송 연결에서 */
  async function sweep(serverId: string, removing = false): Promise<void> {
    const server = options.data.servers.get(serverId)
    if (!server) return
    if (up.leftOn(server)) await useOnline(server, (session, connection) => up.tidy(server, session, connection))
    const { admin } = options
    // root가 만든 것은 묻지 않고 할 수 있을 때만 지운다. 서버를 지울 때가 아니면 이미 열린 통로로만
    if (!admin || !up.leftOn(server, true) || (removing && !admin.silent(server))) return
    await (removing ? useOnline : useOpen)(server, async (session, connection) => {
      if (!removing && !admin.isOpen(server, connection)) return
      const { uid } = await admin.probe(server, connection)
      const home = String(await session.realpath('.'))
      if (uid !== undefined) await admin.use(server, connection, (work) => up.tidy(server, session, connection, adminHands(work, uid, home)), { passive: true })
    })
  }
  const sweepLater = (serverId: string): void => void sweep(serverId).catch(() => {})

  /** 적어 둔 줄 하나를 되살린다. 이상한 것은 버린다. 남겨야 하는 이 PC의 임시 파일을 돌려준다 */
  async function revive({ line, paths, plan, adopt }: Restored): Promise<string[]> {
    const partials = line.ledger.partials.map(([, partial]) => partial)
    const there = options.data.servers.get(line.serverId) !== undefined
    let work: Work
    if (line.direction === 'download') {
      const read = await readPlan(plan, remoteNode)
      const root = read && downloadRoot(read.head)
      if (!read || !root || read.item.files.length !== line.files) return []
      if (!partials.every((partial) => downloadTemp(root, partial)) || !paths.every((path) => path === null || below(root, path))) return []
      // 지운 서버의 것은 이 PC의 임시 파일만 치운다
      if (!there) {
        for (const partial of partials) await removeKeptPart(root, partial.temp)
        return []
      }
      work = downloads.restore({ direction: 'download', root, item: read.item }, paths, line.admin === true)
    } else {
      const read = await readPlan(plan, localNode)
      const head = read && uploadHead(read.head)
      // 창이 말하는 폴더(state.json)와 올리는 폴더(계획)가 다르면 버린다
      if (!there || !read || !head || head.folder !== line.folder || read.item.files.length !== line.files) return []
      if (!partials.every((partial) => uploadTemp(head.root, partial)) || !paths.every((path) => path === null || under(head.root, path))) return []
      work = up.restore({ direction: 'upload', ...head, item: read.item }, paths, line.admin === true)
    }
    adopt(work)
    restore(line, work)
    return partials.map((partial) => partial.temp)
  }

  async function load(): Promise<void> {
    const found = await store!.load()
    up.restoreKept(keptTemps(found.extras), new Set(found.lines.flatMap(({ line }) => line.ledger.partials.map(([, partial]) => partial.temp))))
    const kept = new Set<string>()
    for (const one of found.lines) for (const temp of await revive(one)) kept.add(temp)
    // 강제로 꺼져 남은 것. 적어 둔 것만 지운다
    const parts = Array.isArray(found.extras['parts']) ? found.extras['parts'] : []
    for (const part of parts) {
      if (!Array.isArray(part) || typeof part[0] !== 'string' || typeof part[1] !== 'string') continue
      if (!kept.has(part[1]) && downloadRoot({ root: part[0] }) && below(part[0], part[1])) await removeKeptPart(part[0], part[1])
    }
    store!.open()
    restored = queue.list().filter((line) => line.state === 'paused').map((line) => line.id)
  }
  /** 아직 알리지 않은, 되살린 멈춘 줄 */
  let restored: number[] = []
  const loaded = store ? load().catch((error: unknown) => console.warn('전송 목록을 되살리지 못했어요', (error as NodeJS.ErrnoException).code ?? '')) : Promise.resolve()

  return {
    ...rest,
    /** 편집기가 저장 앞에 묻는다: 그 파일을 덮는 중인지 */
    uploading: up.replacer.writing,
    cancel(id: number): void {
      const serverId = queue.list().find((line) => line.id === id)?.serverId
      cancel(id)
      if (serverId) sweepLater(serverId)
    },
    cancelAll(serverId: string): void {
      cancelAll(serverId)
      sweepLater(serverId)
    },
    /** 조회 연결이 연결됐다. 끊겨서 멈춘 것을 이어 하고, 그사이 취소해 남은 것을 치운다 */
    connected(serverId: string): void {
      connected(serverId)
      sweepLater(serverId)
    },
    /** 되살린 줄의 번호와 겹치지 않게 다 읽은 뒤에 */
    start: async (...args: Parameters<typeof start>) => (await loaded, start(...args)),
    /** 적어 둔 것을 다 되살렸다 */
    loaded,
    async takeRestored() {
      await loaded
      const ids = new Set(restored.splice(0))
      return queue.list().filter((line) => ids.has(line.id) && line.state === 'paused')
    },
    /** 적는 중 */
    get saving(): boolean {
      return store?.busy ?? false
    },
    idle: (): Promise<void> => store?.idle() ?? Promise.resolve(),
    look: (serverId: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, downloads.prepare(paths)),
    /** paths는 main이 확인한 이 PC의 경로, folder는 서버의 폴더 */
    lookUpload: (serverId: string, folder: string, paths: string[]): Promise<Result<DownloadLook>> => look(serverId, up.prepare(folder, paths)),
    /**
     * 서버를 목록에서 지우기 앞서 부른다. 지운 뒤에는 그 서버에 다시 갈 수 없어서, 전송을 멈추고 남긴 임시 파일과
     * 폴더를 지워 본다. 답이 없는 서버를 기다리지 않는다
     */
    async removing(serverId: string): Promise<void> {
      const tidied = async (): Promise<void> => {
        await loaded
        await stopServerLines(serverId)
        await sweep(serverId, true)
      }
      let timer: NodeJS.Timeout | undefined
      await Promise.race([tidied().catch(() => {}), new Promise<void>((resolve) => (timer = setTimeout(resolve, options.removeTidyMs ?? transferRemoveTidyMs)))])
      clearTimeout(timer)
    },
    async reveal(id: number): Promise<Result<void>> {
      const path = revealPath(id)
      if (!path || !(await lstat(path).catch(() => undefined))) return fail('not-found', '받은 것을 찾을 수 없어요')
      reveal(path)
      return { ok: true, value: undefined }
    },
    /** 앱이 꺼진다. 이어 할 것은 적어 두고, 받던 것 가운데 못 이을 임시 파일은 바로 지운다 */
    closeAll(): void {
      // 그만두기 전의 모습을 적는다
      store?.close()
      up.closeAll()
      closeAll()
      downloads.closeAll()
    }
  }
}

export type Transfers = ReturnType<typeof createTransfers>

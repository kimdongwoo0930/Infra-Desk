// 전송 목록과 차례. 서버마다 정한 수의 "줄"이 파일을 하나씩 받는다. 줄마다 SFTP 채널 하나.
// 전송 전용 연결을 쓴다. Electron을 가져오지 않는다
import { lstat } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { basename } from 'node:path'
import type { DownloadLook, NameAnswer, Transfer } from '../../../shared/models/transfer'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import { transferChunkBytes, transferFilesPerServer, transferMaxDepth, transferMaxEntries, transferNotifyMs, transferReadParallel, transferUnknownMaxBytes } from '../../config/transfer'
import { freeBytes, LocalError, localError, openFolder, type LocalFailure } from '../../localFiles/downloadFolder'
import { makeFolder, place, removePart } from '../../localFiles/partFile'
import { expandPath } from '../../system/paths'
import { platform } from '../../system/platform'
import type { DataService } from '../../store/dataService'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createFileLinks, type FileLinksOptions } from '../files/links'
import { FileError } from '../files/list'
import type { Session } from '../files/session'
import { DownloadError, downloadFile, type DownloadFailure } from './download'
import { checkRename, planNames, resolveAnswers, type FileJob, type FolderJob, type Item, type Planned } from './plan'
import { scan, TooMany, type ScanLimits } from './scan'

export interface TransfersOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  /** 설정의 '~/'를 푸는 홈. 시험은 임시 폴더 */
  home: () => string
  /** 잠들지 않게 붙든다. 돌려주는 것을 부르면 푼다 */
  holdAwake: () => () => void
  /** Finder·탐색기에서 보이기 */
  reveal: (path: string) => void
  changed: (all: Transfer[]) => void
  /** 아래는 시험에서 작은 값을 쓴다 */
  idleMs?: () => number
  openMs?: number
  requestMs?: number
  notifyMs?: number
  filesPerServer?: number
  chunk?: number
  parallel?: number
  unknownMax?: number
  scanLimits?: Partial<ScanLimits>
  free?: (folder: string) => Promise<number>
}

const FOLDER_MESSAGES: Record<'folder-missing' | 'folder-denied', string> = {
  'folder-missing': '다운로드 폴더가 없어요. 설정에서 다시 골라 주세요',
  'folder-denied': '다운로드 폴더에 쓸 수 없어요. 폴더의 권한을 확인해 주세요'
}

const REASONS: Record<DownloadFailure | LocalFailure, string> = {
  permission: '권한이 없어서 받지 못했어요',
  'not-found': '서버에서 없어졌어요',
  'not-regular': '받을 수 없는 종류의 파일이에요',
  shrunk: '받는 동안 서버의 파일이 짧아졌어요',
  'too-big': '크기를 알 수 없는 파일이 너무 커요',
  cancelled: '취소했어요',
  disconnected: '연결이 끊겨서 멈췄어요',
  failed: '받지 못했어요',
  'folder-missing': '받는 폴더가 없어졌어요',
  'folder-denied': '이 PC의 폴더에 쓸 수 없어요',
  unsafe: '받는 폴더 밖을 가리키는 링크가 있어서 받지 않았어요',
  exists: '그사이 같은 이름이 생겨서 받지 않았어요',
  'not-file': '링크나 폴더라서 덮어쓰지 않았어요',
  'disk-full': '이 PC의 디스크가 꽉 찼어요'
}

const reasonOf = (error: unknown): string => {
  if (error instanceof DownloadError) return REASONS[error.kind]
  return REASONS[error instanceof LocalError ? error.kind : localError(error).kind]
}

const gigabytes = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.ceil(bytes / 1e6))}MB`)

interface Line {
  shown: Transfer
  server: Server
  bound: Bound
  root: string
  item: Item
  /** 다음에 받을 파일 */
  next: number
  /** 지금 받는 파일 수 */
  active: number
  failed: number
  firstReason?: string
  cancel: AbortController
  /** 폴더를 만드는 일. 처음 차례가 온 줄이 한 번 */
  folders?: Promise<void>
  /** 다 끝난 줄은 다시 고르지 않는다 */
  closed: boolean
  /** 받은 것이 생긴 자리. 보이기에 쓴다 */
  path?: string
}

interface Look {
  ticket: number
  bound: Bound
  root: string
  planned: Planned[]
}

export function createTransfers({ data, home, holdAwake, reveal, changed, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, notifyMs = transferNotifyMs, filesPerServer = transferFilesPerServer, chunk = transferChunkBytes, parallel = transferReadParallel, unknownMax = transferUnknownMaxBytes, scanLimits, free = freeBytes }: TransfersOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs: wakeProbeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })
  const limits: ScanLimits = { entries: transferMaxEntries, depth: transferMaxDepth, ...scanLimits }

  const lines = new Map<number, Line>()
  const looks = new Map<string, Look>()
  const looking = new Map<string, AbortController>()
  /** 서버마다 도는 줄의 수 */
  const lanes = new Map<string, number>()
  const temps = new Set<string>()
  let lastId = 0
  let lastTicket = 0
  let closed = false

  // ---- 화면에 알리기와 잠들지 않게 ----
  let timer: NodeJS.Timeout | undefined
  let told = 0
  let release: (() => void) | undefined
  const list = (): Transfer[] => [...lines.values()].map((line) => ({ ...line.shown }))
  function tell(): void {
    timer = undefined
    told = performance.now()
    changed(list())
  }
  function notify(): void {
    if (closed || timer) return
    const wait = told + notifyMs - performance.now()
    timer = setTimeout(tell, Math.max(0, wait))
  }
  function update(): void {
    const busy = !closed && [...lines.values()].some(({ shown }) => shown.state === 'waiting' || shown.state === 'running')
    if (busy) release ??= holdAwake()
    else if (release) {
      release()
      release = undefined
    }
    notify()
  }

  // ---- 차례 ----
  const open = (line: Line): boolean => !line.closed && !line.cancel.signal.aborted
  const nextLine = (serverId: string): Line | undefined =>
    [...lines.values()].find((line) => line.server.id === serverId && open(line) && (line.next < line.item.files.length || (line.item.files.length === 0 && line.active === 0)))

  function stop(line: Line, message: string): void {
    if (!open(line)) return
    line.closed = true
    line.cancel.abort()
    line.shown.state = 'stopped'
    line.shown.message = message
    update()
  }
  function stopServer(serverId: string, message: string): void {
    for (const line of lines.values()) if (line.server.id === serverId) stop(line, message)
  }

  function finish(line: Line): void {
    if (!open(line) || line.active > 0 || line.next < line.item.files.length) return
    line.closed = true
    if (line.failed === 0) line.shown.state = 'done'
    else {
      line.shown.state = 'stopped'
      line.shown.message = line.shown.isFolder ? `파일 ${line.failed}개를 받지 못했어요. ${line.firstReason}` : line.firstReason
    }
    update()
  }

  async function makeFolders(line: Line): Promise<void> {
    for (const folder of line.item.folders) {
      if (line.cancel.signal.aborted) return
      folder.path = await makeFolder(line.root, folder.parent?.path ?? line.root, folder.name, folder.mode)
      if (!folder.parent) {
        line.path = folder.path
        line.shown.name = basename(folder.path)
      }
    }
  }

  const folderPath = (line: Line, folder: FolderJob | undefined): string => folder?.path ?? line.root

  async function receive(line: Line, job: FileJob, session: Session): Promise<void> {
    const folder = folderPath(line, job.folder)
    const before = line.shown.bytesDone
    let got = 0
    let temp: string | undefined
    try {
      temp = await downloadFile({
        session,
        path: job.remote.path,
        follow: job.remote.follow === true,
        root: line.root,
        folder,
        signal: line.cancel.signal,
        chunk,
        parallel,
        unknownMax,
        temp: (path) => temps.add((temp = path)),
        progress: (bytes) => {
          line.shown.bytesDone += bytes - got
          got = bytes
          notify()
        }
      })
      if (line.cancel.signal.aborted) return
      const final = await place(line.root, temp, folder, job.name, job.mode)
      if (!job.folder) {
        line.path = final
        line.shown.name = basename(final)
      }
      line.shown.filesDone++
    } catch (error) {
      line.shown.bytesDone = Math.max(before, line.shown.bytesDone - got)
      throw error
    } finally {
      if (temp) {
        await removePart(temp)
        temps.delete(temp)
      }
    }
  }

  /** 줄의 다음 파일 하나. 연결이 끊겼으면 false */
  async function step(line: Line, session: Session): Promise<boolean> {
    const job = line.item.files[line.next]
    if (job) line.next++
    line.active++
    line.shown.state = 'running'
    update()
    try {
      const now = data.servers.get(line.server.id)
      if (!now || !sameBound(line.bound, boundTo(now))) {
        stop(line, '서버 정보가 바뀌었어요')
        return true
      }
      try {
        await (line.folders ??= makeFolders(line))
      } catch (error) {
        stop(line, reasonOf(error))
        return true
      }
      if (!job || line.cancel.signal.aborted) return true
      await receive(line, job, session)
    } catch (error) {
      if (line.cancel.signal.aborted) return true
      if (session.dead || (error instanceof DownloadError && error.kind === 'disconnected')) {
        // finally의 finish()보다 먼저 멈춰야 '끝'이 되지 않는다
        stopServer(line.server.id, REASONS.disconnected)
        return false
      }
      line.failed++
      line.firstReason ??= reasonOf(error)
    } finally {
      line.active--
      finish(line)
    }
    return true
  }

  /** 서버의 줄을 정한 수까지 돌린다 */
  function pump(serverId: string): void {
    while (!closed && (lanes.get(serverId) ?? 0) < filesPerServer && nextLine(serverId)) {
      lanes.set(serverId, (lanes.get(serverId) ?? 0) + 1)
      void lane(serverId)
    }
  }

  async function lane(serverId: string): Promise<void> {
    let left = false
    /** 채널을 더 받지 못해 물러났다. 다시 돌리면 끝없이 돈다 */
    let refused = false
    const leave = (): void => {
      if (left) return
      left = true
      lanes.set(serverId, lanes.get(serverId)! - 1)
    }
    try {
      const server = data.servers.get(serverId)
      if (!server) return stopServer(serverId, '서버를 찾을 수 없어요')
      await links.use(server, async (primary) => {
        const own = await links.another(server).catch(() => undefined)
        // 서버가 채널을 더 주지 않으면 남는 줄 하나가 먼저 연 채널로 받는다
        if (!own && lanes.get(serverId)! > 1) {
          refused = true
          return leave()
        }
        const session = own ?? primary
        try {
          for (let line = nextLine(serverId); line && !closed; line = nextLine(serverId)) {
            // 첫 await 전에 차례를 가져간다
            if (!(await step(line, session))) return
            if (session.dead) return stopServer(serverId, REASONS.disconnected)
          }
        } finally {
          own?.drop()
        }
      })
    } catch (error) {
      // 이어 하기가 생기기 전까지는 저절로 다시 붙지 않는다
      stopServer(serverId, error instanceof FileError && error.kind === 'disconnected' ? REASONS.disconnected : '서버에 연결하지 못했어요')
    } finally {
      leave()
      // 끝나는 사이에 더해진 것
      if (!refused) pump(serverId)
    }
  }

  // ---- 화면이 부르는 것 ----
  async function look(serverId: string, paths: string[]): Promise<Result<DownloadLook>> {
    const server = data.servers.get(serverId)
    if (!server) return fail('failed', '서버를 찾을 수 없어요')
    looking.get(serverId)?.abort()
    const stopper = new AbortController()
    looking.set(serverId, stopper)
    looks.delete(serverId)
    const cancelled = fail('cancelled', '그만뒀어요')
    try {
      let root: string
      try {
        const folder = expandPath(data.settings.get().files.downloadDir, home())
        if (!folder) throw new LocalError('folder-missing')
        root = await openFolder(folder)
      } catch (error) {
        const code = localError(error).kind === 'folder-denied' ? 'folder-denied' : 'folder-missing'
        return fail(code, FOLDER_MESSAGES[code])
      }
      const aborted = new Promise<never>((_, reject) => stopper.signal.addEventListener('abort', () => reject(new FileError('cancelled')), { once: true }))
      const scanned = await Promise.race([links.use(server, (session) => scan(session, [...new Set(paths)], limits, stopper.signal)), aborted])
      const { planned, same } = await planNames(root, scanned.roots, platform().os)
      if (stopper.signal.aborted) return cancelled
      const ticket = ++lastTicket
      looks.set(serverId, { ticket, bound: boundTo(server), root, planned })
      let files = 0
      let bytes = 0
      const count = (node: Planned): void => {
        if (node.remote.kind === 'file') {
          files++
          bytes += node.remote.size
        }
        node.children.forEach(count)
      }
      planned.forEach(count)
      return { ok: true, value: { ticket, files, bytes, same, skipped: scanned.skipped } }
    } catch (error) {
      if (stopper.signal.aborted) return cancelled
      if (error instanceof TooMany) return fail('too-many', '파일이 너무 많거나 폴더를 읽는 데 너무 오래 걸려요. 나눠서 받아 주세요')
      if (error instanceof LocalError) return fail(error.kind, REASONS[error.kind])
      const kind = error instanceof FileError ? error.kind : 'failed'
      if (kind === 'permission') return fail('permission', REASONS.permission)
      if (kind === 'not-found') return fail('not-found', REASONS['not-found'])
      if (kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
      return fail('failed', '서버의 파일을 읽지 못했어요')
    } finally {
      if (looking.get(serverId) === stopper) looking.delete(serverId)
    }
  }

  async function start(serverId: string, ticket: number, answers: NameAnswer[]): Promise<Result<number[]>> {
    const found = looks.get(serverId)
    const server = data.servers.get(serverId)
    const stale = fail('stale', '다시 골라 주세요')
    if (!found || found.ticket !== ticket || !server || !sameBound(found.bound, boundTo(server))) return stale
    const resolved = resolveAnswers(found.planned, answers, platform().os)
    if (!resolved.ok) return fail(resolved.code, resolved.code === 'invalid-name' ? '쓸 수 없는 이름이에요' : resolved.code === 'need-answer' ? '같은 이름을 어떻게 할지 골라 주세요' : '요청이 올바르지 않아요')
    const need = resolved.items.reduce((sum, item) => sum + item.files.reduce((all, file) => all + file.remote.size, 0), 0)
    const pending = [...lines.values()].reduce((sum, line) => sum + (open(line) ? Math.max(0, line.shown.bytes - line.shown.bytesDone) : 0), 0)
    let room: number
    try {
      room = await free(found.root)
    } catch {
      return fail('folder-missing', FOLDER_MESSAGES['folder-missing'])
    }
    // 그사이 같은 번호로 또 불렀으면 한 번만
    if (looks.get(serverId) !== found) return stale
    if (need + pending > room) return fail('no-space', `이 PC의 공간이 ${gigabytes(need + pending - room)} 모자라요`)
    looks.delete(serverId)
    const ids = resolved.items.map((item) => {
      const id = ++lastId
      lines.set(id, {
        shown: { id, serverId, direction: 'download', name: item.name, isFolder: item.isFolder, files: item.files.length, filesDone: 0, bytes: item.files.reduce((all, file) => all + file.remote.size, 0), bytesDone: 0, state: 'waiting', ...(item.skipped && { skipped: item.skipped }) },
        server,
        bound: found.bound,
        root: found.root,
        item,
        next: 0,
        active: 0,
        failed: 0,
        cancel: new AbortController(),
        closed: false
      })
      return id
    })
    update()
    pump(serverId)
    return { ok: true, value: ids }
  }

  function cancel(id: number): void {
    const line = lines.get(id)
    if (!line || (line.shown.state !== 'stopped' && !open(line))) return
    line.closed = true
    line.cancel.abort()
    line.shown.state = 'cancelled'
    delete line.shown.message
    update()
  }

  return {
    look,
    lookCancel(serverId: string): void {
      looking.get(serverId)?.abort()
      looks.delete(serverId)
    },
    start,
    list,
    cancel,
    async checkName(serverId: string, ticket: number, key: number, name: string): Promise<string | null> {
      const found = looks.get(serverId)
      if (!found || found.ticket !== ticket) return '다시 골라 주세요'
      return checkRename(found.planned, key, name, platform().os).catch((error: unknown) => reasonOf(error))
    },
    remove(id: number): void {
      const line = lines.get(id)
      if (!line || open(line)) return
      lines.delete(id)
      update()
    },
    cancelAll(serverId: string): void {
      // 멈춘 줄의 까닭은 남긴다
      for (const line of [...lines.values()]) if (line.server.id === serverId && open(line)) cancel(line.shown.id)
    },
    clearDone(serverId: string): void {
      for (const [id, line] of lines) if (line.server.id === serverId && !open(line)) lines.delete(id)
      update()
    },
    async reveal(id: number): Promise<Result<void>> {
      const path = lines.get(id)?.path
      if (!path || !(await lstat(path).catch(() => undefined))) return fail('not-found', '받은 것을 찾을 수 없어요')
      reveal(path)
      return { ok: true, value: undefined }
    },
    serversChanged(): void {
      links.serversChanged((id) => data.servers.get(id))
      for (const [id, line] of lines) {
        const now = data.servers.get(line.server.id)
        if (!now) {
          line.closed = true
          line.cancel.abort()
          lines.delete(id)
        } else if (!sameBound(line.bound, boundTo(now))) stop(line, '서버 정보가 바뀌었어요')
      }
      for (const id of [...looks.keys()]) if (!data.servers.get(id)) looks.delete(id)
      update()
    },
    probe: (): void => links.probe(),
    /** 도는 다운로드의 줄 수. 끄기 전에 묻는다 */
    running: (): number => [...lines.values()].filter(open).length,
    /** 앱이 꺼진다. 받던 임시 파일은 바로 지운다 */
    closeAll(): void {
      closed = true
      clearTimeout(timer)
      for (const line of lines.values()) line.cancel.abort()
      for (const stopper of looking.values()) stopper.abort()
      links.closeAll()
      for (const temp of temps) {
        try {
          rmSync(temp, { force: true })
        } catch {
          // 지우지 못해도 끄는 것은 막지 않는다
        }
      }
      release?.()
      release = undefined
    },
    connections: (): number => links.count()
  }
}

export type Transfers = ReturnType<typeof createTransfers>

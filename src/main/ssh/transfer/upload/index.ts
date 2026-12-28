// 업로드: 이 PC에서 훑고, 서버의 폴더와 견주고, 임시 파일로 올려 이름을 주거나 덮어쓴다
import { randomBytes } from 'node:crypto'
import type { Server } from '../../../../shared/models/server'
import { computerName } from '../../../../shared/config/os'
import { fail } from '../../../../shared/rules/serverRules'
import { checkFileName } from '../../../../shared/rules/fileName'
import { changedSince, type Stamp } from '../../../../shared/rules/changed'
import { numbered } from '../../../../shared/rules/localName'
import { isServerPath, joinPath } from '../../../../shared/rules/path'
import { folderMaxEntries, folderReadMaxMs } from '../../../config/serverFiles'
import { replaceBaseMs, replaceBatchMax, replaceBatchMaxPathBytes, replaceMinBytesPerSecond, replaceWaitMaxMs, replaceWaitPollMs, resumeMinBytes, resumeTailBytes, transferChunkBytes, transferFolderParallel, transferMaxDepth, transferMaxEntries, transferUploadParallel } from '../../../config/transfer'
import { headHash } from '../../../localFiles/hash'
import { localAttrs, openSource, SourceError, type SourceFailure, type SourceFile } from '../../../localFiles/source'
import type { Recorder } from '../../../log/record'
import type { DataService } from '../../../store/dataService'
import { platform } from '../../../system/platform'
import { boundTo, sameBound, type Bound } from '../../files/bound'
import { attrsOf, FileError, listFolder, whole } from '../../files/list'
import { renameNew } from '../../files/rename'
import { isTempPath, removeTemp } from '../../files/save'
import { SFTP_STATUS, SftpError, type Session } from '../../files/session'
import { S_IFDIR, S_IFREG, TooMany, type ScanLimits } from '../download/scan'
import { limited } from '../limit'
import { checkRename, planNames, resolveAnswers, whereOf, type Existing, type FolderJob, type Item, type Place } from '../names'
import { gigabytes, type FileContext, type Later, type Prepare, type Queue, type Work } from '../queue'
import type { Partial as Kept } from '../resume/ledger'
import { remoteHash } from '../resume/remoteHash'
import { AskError, Interrupted, paused } from '../resume/signals'
import { looksSent, sameStamp, verify } from '../resume/verify'
import { stampOf, uploadError, UploadError, uploadFile, type UploadFailure } from './file'
import { BUSY, createReplacer, type OwnFolder } from './overwrite'
import type { KeptTemps } from './plan'
import { BadName, scanLocal, type LocalNode } from './scan'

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

export interface UploadOptions {
  data: DataService
  use: Queue['use']
  /** 덮어쓰기와 치우기. 새로 로그인하지 않는다 */
  useOpen: Queue['useOpen']
  log: Recorder
  /** 적어 둘 것이 디스크에 남을 때까지 */
  recorded?: () => Promise<void>
  /** 아래는 시험에서 작은 값을 쓴다 */
  chunk?: number
  uploadParallel?: number
  scanLimits?: Partial<ScanLimits>
  listEntries?: number
  replaceMax?: number
  replaceWait?: { pollMs: number; maxMs: number }
  /** 서버의 남은 자리 */
  serverFree?: typeof freeOn
  resumeMin?: number
  resumeTail?: number
}

const NUMBERS_MAX = 1000

const reasons = (pc: string): Record<UploadFailure | `local-${SourceFailure}`, string> => ({
  permission: '권한이 없어서 올리지 못했어요',
  'folder-gone': '서버의 폴더가 없어졌어요',
  disconnected: '연결이 끊겨서 멈췄어요',
  cancelled: '취소했어요',
  shrunk: `올리는 동안 이 ${pc}의 파일이 짧아졌어요`,
  exposed: '서버가 임시 파일을 남도 읽게 만들어서 올리지 않았어요',
  exists: '그사이 같은 이름이 생겨서 올리지 않았어요',
  'not-file': '링크나 폴더라서 덮어쓰지 않았어요',
  unsafe: '서버에 같은 이름의 링크나 파일이 있어서 올리지 않았어요',
  'disk-full': '서버의 디스크가 꽉 찼어요',
  'not-writable': '쓸 수 없는 파일이라 덮어쓰지 않았어요',
  changed: '그사이 파일이 바뀌어서 덮어쓰지 않았어요',
  folder: '서버의 임시 폴더가 바뀌어서 덮어쓰지 않았어요',
  busy: '앞의 덮어쓰기가 서버에서 아직 끝나지 않았어요',
  'no-shell': '이 서버에서는 덮어쓸 수 없어요',
  'server-changed': '서버 정보가 바뀌었어요',
  failed: '올리지 못했어요',
  'local-gone': `이 ${pc}에서 없어졌어요`,
  'local-denied': `이 ${pc}의 파일을 읽을 권한이 없어요`,
  'local-not-file': '올릴 수 없는 종류의 파일이에요',
  'local-unsafe': '고른 폴더 밖을 가리키는 링크가 있어서 올리지 않았어요',
  'local-failed': `이 ${pc}의 파일을 읽지 못했어요`
})

const reasonOf = (error: unknown): string => {
  const REASONS = reasons(computerName(platform().os))
  if (error instanceof UploadError) return REASONS[error.kind]
  if (error instanceof SourceError) return REASONS[`local-${error.kind}`]
  return REASONS.failed
}

const tempName = (folder: string): string => joinPath(folder, `.infradesk-${randomBytes(12).toString('hex')}`)
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/'))
/** 우리 임시 폴더를 지운다. 비어 있지 않으면(남긴 새 파일) 두고 false */
async function removeFolder(session: Session, path: string): Promise<boolean> {
  if (!isTempPath(path)) return true
  try {
    await session.rmdir(path)
    return true
  } catch (error) {
    return error instanceof SftpError && error.status === SFTP_STATUS.noSuchFile
  }
}
const statusOf = (error: unknown): number | undefined => (error instanceof SftpError ? error.status : undefined)
const typeOf = (attrs: unknown): number => whole(attrsOf(attrs)['mode'], 0xffff) & 0o170000

/** 없으면 undefined */
async function at(session: Session, path: string): Promise<number | undefined> {
  try {
    return typeOf(await session.lstat(path))
  } catch (error) {
    if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
    throw error
  }
}

/** 종류와 크기, 수정한 때. 없으면 undefined */
async function stampAt(session: Session, path: string): Promise<(Stamp & { type: number }) | undefined> {
  try {
    return stampOf(await session.lstat(path))
  } catch (error) {
    if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
    throw error
  }
}

/** 남은 자리(byte). 서버에 확장이 없으면 undefined */
async function freeOn(session: Session, folder: string): Promise<number | undefined> {
  const space = attrsOf(await session.statvfs(folder).catch(() => undefined))
  const blocks = space['f_bavail']
  const size = space['f_frsize']
  return typeof blocks === 'number' && typeof size === 'number' && size > 0 ? blocks * size : undefined
}

/** merge: 이미 있으면 그때 다시 보고 폴더일 때만 그 안에 넣는다 */
async function makeFolder(session: Session, parent: string, name: string, mode: 'fail' | 'next' | 'merge', unix: number): Promise<string> {
  for (let n = 0; n < NUMBERS_MAX; n++) {
    const path = joinPath(parent, numbered(name, n, true))
    try {
      await session.mkdirWith(path, unix)
      return path
    } catch (error) {
      const there = statusOf(error) === undefined ? undefined : await at(session, path)
      if (there === undefined) throw uploadError(session, error)
      if (mode === 'merge') {
        if (there !== S_IFDIR) throw new UploadError('unsafe')
        return path
      }
      if (mode === 'fail') break
    }
  }
  throw new UploadError('exists')
}

function byDepth<N>(folders: FolderJob<N>[]): FolderJob<N>[][] {
  const levels: FolderJob<N>[][] = []
  const depth = new Map<FolderJob<N>, number>()
  // 부모가 앞에 온다
  for (const folder of folders) {
    const at = folder.parent ? depth.get(folder.parent)! + 1 : 0
    depth.set(folder, at)
    ;(levels[at] ??= []).push(folder)
  }
  return levels
}

/** 새 파일의 임시 파일에 이름을 준다. 돌려주는 것은 생긴 이름 */
async function place(session: Session, temp: string, folder: string, name: string, mode: 'fail' | 'next', trying: (name: string) => void): Promise<string> {
  for (let n = 0; n < NUMBERS_MAX; n++) {
    const final = numbered(name, n, false)
    if (n > 0) trying(final)
    try {
      await renameNew(session, temp, joinPath(folder, final))
      return final
    } catch (error) {
      const there = statusOf(error) === undefined ? undefined : await at(session, joinPath(folder, final))
      if (there === undefined) throw uploadError(session, error)
      if (mode === 'fail') break
    }
  }
  throw new UploadError('exists')
}

export function createUploads({ data, use, useOpen, log, chunk = transferChunkBytes, uploadParallel = transferUploadParallel, scanLimits, listEntries = folderMaxEntries, replaceMax = replaceBatchMax, replaceWait = { pollMs: replaceWaitPollMs, maxMs: replaceWaitMaxMs }, serverFree = freeOn, resumeMin = resumeMinBytes, resumeTail = resumeTailBytes, recorded = () => Promise.resolve() }: UploadOptions) {
  const limits: ScanLimits = { entries: transferMaxEntries, depth: transferMaxDepth, parallel: transferFolderParallel, ...scanLimits }
  /** 지우지 못한 우리 임시 파일과, 다 쓴 우리 임시 폴더. 그 서버의 다음 전송 연결에서 지운다 */
  const left = new Map<string, Map<string, Bound>>()
  const spent = new Map<string, Map<string, Bound>>()
  const note = (map: Map<string, Map<string, Bound>>, serverId: string, path: string, bound: Bound): void => {
    const paths = map.get(serverId) ?? new Map<string, Bound>()
    map.set(serverId, paths.set(path, bound))
  }
  const remember = (serverId: string, path: string, bound: Bound): void => note(left, serverId, path, bound)

  /**
   * 안 끝난 줄이 쓰는 덮어쓰기 폴더. 지금은 지우지 않는다(tidy는 spent만 본다).
   * 같이 적어 두어, 그대로 꺼지면 다음에 켰을 때 spent가 된다
   */
  const using = new Map<string, Map<string, Bound>>()

  async function tidy(server: Server, session: Session): Promise<void> {
    const each = async (paths: Map<string, Bound> | undefined, remove: (path: string) => Promise<boolean>): Promise<void> => {
      for (const [path, bound] of [...(paths ?? [])]) if (!session.dead && sameBound(bound, boundTo(server)) && (await remove(path))) paths!.delete(path)
    }
    // 파일 먼저, 그다음 빈 폴더
    await each(left.get(server.id), (path) => removeTemp(session, path))
    await each(spent.get(server.id), (path) => removeFolder(session, path))
  }

  const replacer = createReplacer({
    recorded,
    use: useOpen,
    data,
    log,
    drop: (item) => remember(item.server.id, item.temp, item.bound),
    tidy,
    maxPairs: replaceMax,
    wait: replaceWait,
    maxPathBytes: replaceBatchMaxPathBytes,
    timeoutMs: (bytes) => replaceBaseMs + Math.ceil((bytes / replaceMinBytesPerSecond) * 1000)
  })

  /**
   * 덮어쓰기의 임시 파일을 두는, 나만 들어가는 폴더. 올릴 맨 위 폴더 안에 만든다
   * (남이 쓸 수 있는 폴더에서도 그 안의 것은 바꿔치기할 수 없다. commands/files/common/replace.ts)
   */
  async function privateFolder(session: Session, server: Server, bound: Bound, root: string): Promise<string> {
    const path = tempName(root)
    note(using, server.id, path, bound)
    try {
      await session.mkdirWith(path, 0o700)
      const attrs = await session.lstat(path)
      if (typeOf(attrs) !== S_IFDIR || (whole(attrsOf(attrs)['mode'], 0xffff) & 0o077) !== 0) throw new UploadError('exposed')
      return path
    } catch (error) {
      using.get(server.id)?.delete(path)
      if (!(await removeFolder(session, path))) note(spent, server.id, path, bound)
      throw uploadError(session, error)
    }
  }

  /** 이어 붙일 만큼 옮겼거나 다 옮겼다 */
  const resumable = (partial: Kept): boolean => partial.temp !== '' && partial.mark > 0 && (partial.mark >= resumeMin || partial.mark === partial.size)

  /** session의 손잡이에서 length만큼. 파일이 짧으면 덜 채운다 */
  async function readFully(session: Session, handle: Buffer, buffer: Buffer, length: number, position: number): Promise<number> {
    let got = 0
    while (got < length) {
      const more = await session.read(handle, buffer, got, length - got, position + got).catch((error: unknown) => {
        if (statusOf(error) === SFTP_STATUS.eof) return 0
        throw error
      })
      if (!more) break
      got += more
    }
    return got
  }

  async function localHash(source: LocalNode, length: number, signal: AbortSignal): Promise<string | undefined> {
    const file = await openSource(source.path, { follow: source.follow, within: source.within })
    try {
      return await headHash((buffer, size, position) => file.read(buffer, size, position), length, signal)
    } finally {
      await file.close()
    }
  }

  /** 덮다 만 그대로인지: 대상의 내용이 임시 파일의 앞부분(대상의 크기만큼)과 같다. 견줄 수 없으면 아니다 */
  async function halfWritten({ connection, server, signal, checking }: FileContext, partial: Kept, target: string, size: number): Promise<boolean> {
    if (size === 0) return true
    if (size > partial.size) return false
    checking(true)
    try {
      const [theirs, ours] = await Promise.all([target, partial.temp].map((path) => remoteHash({ connection, server, log, signal }, path, size)))
      return theirs !== undefined && theirs === ours
    } finally {
      checking(false)
    }
  }

  /**
   * 지난번의 임시 파일을 확인한다. 이어 올리면 확인한 손잡이를 돌려주고, 처음부터면 지우고 undefined,
   * 물어야 하면 던진다
   */
  async function again(context: FileContext, source: LocalNode, partial: Kept, guarded: boolean): Promise<{ handle: Buffer; local: SourceFile } | undefined> {
    const { server, session, connection, signal, checking } = context
    let handle: Buffer | undefined
    let local: SourceFile | undefined
    let used = false
    try {
      // 확인도 올리기도 이 손잡이로 한다. 크기와 때는 지금 연 것
      const now = await openSource(source.path, { follow: source.follow, within: source.within })
      local = now
      const verdict = await verify({
        partial,
        source: now,
        min: resumeMin,
        async temp() {
          if (guarded) {
            const folder = await session.lstat(parentOf(partial.temp)).catch(() => undefined)
            if (!folder || typeOf(folder) !== S_IFDIR || (whole(attrsOf(folder)['mode'], 0xffff) & 0o077) !== 0) return false
          }
          const named = await stampAt(session, partial.temp)
          if (named?.type !== S_IFREG) return false
          const opened = await session.openWritable(partial.temp).catch(() => undefined)
          if (!Buffer.isBuffer(opened)) return false
          handle = opened
          const attrs = attrsOf(await session.fstat(opened))
          const mode = whole(attrs['mode'], 0xffff)
          // 다 올리고 권한을 되돌린 뒤에 끊겼을 수 있다
          const restored = partial.mark === partial.size && partial.mode !== undefined && (mode & 0o777) === partial.mode
          if ((mode & 0o170000) !== S_IFREG || (!restored && (mode & 0o022) !== 0)) return false
          if ((partial.uid !== undefined && attrs['uid'] !== partial.uid) || whole(attrs['size'], Number.MAX_SAFE_INTEGER) < partial.mark) return false
          checking(true)
          const length = Math.min(resumeTail, partial.mark)
          const [theirs, mine] = [Buffer.alloc(length), Buffer.alloc(length)]
          for (let at = 0; at < length; ) {
            const got = await now.read(mine.subarray(at), length - at, partial.mark - length + at)
            if (!got) return false
            at += got
          }
          return (await readFully(session, opened, theirs, length, partial.mark - length)) === length && mine.equals(theirs)
        },
        async prefix() {
          const [theirs, mine] = await Promise.all([remoteHash({ connection, server, log, signal }, partial.temp, partial.mark), headHash((buffer, size, position) => now.read(buffer, size, position), partial.mark, signal)])
          return theirs !== undefined && theirs === mine
        }
      })
      if (signal.aborted) throw new UploadError('cancelled')
      if (verdict.do === 'resume') {
        used = true
        return { handle: handle!, local: now }
      }
      // 확인하다 끊긴 것은 다음에 다시 본다
      await session.stat(parentOf(partial.temp) || '/').catch((error: unknown) => {
        if (session.dead) throw new UploadError('disconnected')
        if (statusOf(error) === undefined) throw error
      })
      if (partial.temp && !(await removeTemp(session, partial.temp))) remember(server.id, partial.temp, boundTo(server))
      context.keep(undefined)
      context.progress(0)
      if (verdict.do === 'ask') throw new AskError(verdict.ask)
      return undefined
    } finally {
      checking(false)
      if (!used) {
        if (handle) await session.closeHandle(handle).catch(() => {})
        await local?.close()
      }
    }
  }

  function work(bound: Bound, root: string, folder: string, item: Item<LocalNode>, restored?: (string | null)[]): Work {
    const windows = platform().os === 'windows'
    const plan: UploadPlan = { direction: 'upload', root, folder, item, bound }
    restored?.forEach((path, n) => {
      if (path !== null && item.folders[n]) item.folders[n].path = path
    })
    /** 폴더를 한 번 만들어 봤다. 다시 만들 때는 안의 것이 있을 수 있다 */
    let tried = restored !== undefined
    /** 처음 덮어쓸 때 한 번 */
    let holding: Promise<string> | undefined
    /** 이 줄의 임시 파일을 둔 나만 들어가는 폴더. 끝나면 치운다 */
    const mine = new Set<string>()
    const own: OwnFolder = {}
    let owner: Server | undefined
    /** 이 줄이 쓰는 폴더 */
    const hold = (server: Server, path: string): void => {
      owner = server
      mine.add(path)
      note(using, server.id, path, bound)
    }
    /** 줄의 일이 끝났다. 이 줄의 폴더를 치운다. 끊긴 것은 저절로 다시 붙지 않는다. 다음 연결에서 지운다 */
    async function clear(connected: boolean): Promise<void> {
      const made = holding
      holding = undefined
      const path = await made?.catch(() => undefined)
      if (path) mine.add(path)
      const server = owner
      if (!server || !mine.size) return
      // 비어 있지 않으면(남긴 새 파일) 지워지지 않는다
      for (const one of mine) {
        using.get(server.id)?.delete(one)
        note(spent, server.id, one, bound)
      }
      if (connected) await useOpen(server, (session) => tidy(server, session)).catch(() => {})
    }

    /** 다 올린 임시 파일로 덮는다 */
    function cover(context: FileContext, partial: Kept, target: string, expected: Stamp | undefined, began: boolean): Later {
      const { server, signal, finishing, interrupted } = context
      const sending = (): void => context.keep({ ...partial, replacing: true })
      const later = replacer.add({ server, bound, temp: partial.temp, target, expected, size: partial.size, signal, finishing, own, sending, resumed: interrupted, ...(began && { began: true as const }) })
      return { later }
    }

    return {
      direction: 'upload',
      // 링크인 폴더에 올렸어도 화면의 트리는 고른 경로로 안다
      folder,
      name: item.name,
      isFolder: item.isFolder,
      ...(item.skipped && { skipped: item.skipped }),
      sizes: item.files.map((file) => file.source.size),
      plan,
      folderPaths: () => item.folders.map((made) => made.path ?? null),
      ended: clear,
      where: (index) => whereOf(item, index),
      slots: { per: 'server', count: uploadParallel, chunk },
      async ready(session, remaining) {
        // 멈춘 사이 올릴 폴더가 링크로 바뀌면 그 너머에 올린다
        const real = await session.realpath(root).catch((error: unknown) => {
          if (session.dead) throw error
          return undefined
        })
        if (real !== root) return '올릴 폴더가 없어졌거나 바뀌었어요'
        const free = await serverFree(session, root)
        return free !== undefined && remaining > free ? `서버의 공간이 ${gigabytes(remaining - free)} 모자라요` : undefined
      },
      discard(server, partial) {
        // 덮다 만 것은 하나뿐인 온전한 새 파일일 수 있다
        if (partial.replacing) return `덮어쓴 결과를 받지 못했어요. 파일을 확인해 주세요. 새 파일이 남아 있으면 서버의 ${partial.temp}에 있어요`
        if (!partial.temp) return
        remember(server.id, partial.temp, bound)
        const parent = parentOf(partial.temp)
        if (isTempPath(parent)) note(spent, server.id, parent, bound)
        void useOpen(server, (session) => tidy(server, session)).catch(() => {})
      },
      async folders(session, signal, named) {
        const making = limited(limits.parallel)
        let failed = false
        const redo = tried
        tried = true
        // 같은 깊이끼리 나란히. 위의 것이 있어야 아래를 만든다
        for (const level of byDepth(item.folders)) {
          await Promise.all(
            level.map((folder) =>
              making(async () => {
                if (signal.aborted || failed) return
                // scp처럼 이 PC의 권한으로 만들고 서버의 umask가 깎는다
                const mode = windows ? 0o777 : (folder.source.mode & 0o777) | 0o700
                const parent = folder.parent?.path ?? root
                // 지난번에 만든 이름이 있으면 그 폴더에. 안의 것은 만들고 답을 못 받았을 수 있다
                const again = folder.path !== undefined
                folder.path = await makeFolder(session, parent, again ? baseName(folder.path!) : folder.name, again || (redo && folder.parent) ? 'merge' : folder.mode, mode).catch((error: unknown) => {
                  failed = true
                  throw error
                })
                if (!folder.parent) named(baseName(folder.path))
              })
            )
          )
          if (signal.aborted) return
        }
      },
      async file(index, context) {
        const { server, session, signal, progress, named, slots, interrupted, accepted } = context
        const job = item.files[index]!
        const folder = job.folder?.path ?? root
        const target = joinPath(folder, job.name)
        const expected = accepted?.target ?? job.replaces
        /** 지금 적어 둔 것. 옮기는 동안 watermark를 고친다 */
        let partial: Kept | undefined = context.partial && { ...context.partial }
        const set = (next: Kept | undefined): void => context.keep((partial = next))
        /** 덜 올렸거나 지울 임시 파일 */
        let temp: string | undefined
        /** 이어 올리려고 확인해 둔 것. uploadFile에 넘기면 비운다 */
        let kept: { handle: Buffer; local: SourceFile } | undefined
        let sent = 0
        /** 끊겼다 이어 하는 줄: 그 이름이 우리가 넣은 것이면 그 이름. 크기와 때에 더해 내용까지 본다 */
        const arrived = async (ours: Stamp): Promise<string | undefined> => {
          if (!interrupted) return undefined
          const name = context.tried ?? job.name
          const there = await stampAt(session, joinPath(folder, name))
          if (there?.type !== S_IFREG || !looksSent(there, ours) || (job.mode === 'overwrite' && expected && !changedSince(expected, there))) return undefined
          const path = joinPath(folder, name)
          const [theirs, mine] = await Promise.all([remoteHash({ connection: context.connection, server, log, signal }, path, ours.size), localHash(job.source, ours.size, signal).catch(() => undefined)])
          if (signal.aborted) return undefined
          if (theirs !== undefined) return theirs === mine ? name : undefined
          // 해시를 못 재는 계정(SFTP만)은 올릴 때 적어 둔 주인과 같을 때만
          return partial?.uid !== undefined && attrsOf(await session.lstat(path))['uid'] === partial.uid ? name : undefined
        }
        const finished = (name: string): void => {
          if (!job.folder) named(name)
        }
        try {
          if (partial?.replacing) {
            const inside = parentOf(partial.temp)
            hold(server, inside)
            if (!(await replacer.settled(server, context.connection, inside, signal))) {
              if (signal.aborted) return
              throw new Interrupted(true, BUSY)
            }
            const left = await stampAt(session, partial.temp)
            const began = `${partial.temp}.began`
            if (left?.type === S_IFREG && (await stampAt(session, began)) && left.size === partial.size) {
              // 원래 파일을 비우기 시작했었다. 우리가 쓰다 만 그대로면 다시 덮는다
              const there = await stampAt(session, target)
              const answered = there && accepted?.target && !changedSince(accepted.target, there)
              if (there?.type !== S_IFREG || answered || (await halfWritten(context, partial, target, there.size))) {
                progress(partial.size)
                // 견줄 때 본 것과 덮는 때의 것이 다르면 다시 묻는다
                return cover(context, partial, target, there?.type === S_IFREG ? { size: there.size, modifiedAt: there.modifiedAt } : undefined, true)
              }
              // 끊겨서 견주지 못한 것은 다음에 다시 본다
              await session.stat(folder)
              if (signal.aborted) return
              // 그사이 누가 고쳤다. 묻고, 답하면 보통의 덮어쓰기처럼
              await session.unlink(began).catch(() => {})
              set({ ...partial, replacing: undefined })
              progress(partial.size)
              throw new AskError({ kind: 'target', seen: { size: there.size, modifiedAt: there.modifiedAt }, began: true })
            }
            if (!left) {
              const now = await localAttrs(job.source.path, job.source.follow === true)
              const there = await stampAt(session, target)
              if (there?.type === S_IFREG && there.size === partial.size && sameStamp(partial, now)) {
                const [theirs, ours] = await Promise.all([remoteHash({ connection: context.connection, server, log, signal }, target, partial.size), localHash(job.source, partial.size, signal)])
                if (theirs !== undefined && theirs === ours) {
                  progress(partial.size)
                  set(undefined)
                  return
                }
              }
              // 끊겨서 견주지 못한 것은 다음에 다시 본다
              await session.stat(folder)
              if (signal.aborted) return
              set(undefined)
              progress(0)
              if (!sameStamp(context.partial!, now)) throw new AskError({ kind: 'source', seen: { size: now.size, modifiedAt: now.modifiedAt } })
            } else set({ ...partial, replacing: undefined })
          }
          // 이름을 주고 적기 전에 끊겼다
          if (partial && !(partial.temp && (await stampAt(session, partial.temp)))) {
            const name = await arrived(partial)
            if (name) {
              progress(partial.size)
              return finished(name)
            }
          }
          let mode = job.mode
          if (mode === 'overwrite') {
            const there = await stampAt(session, target)
            if (there === undefined) mode = 'fail'
            else if (there.type !== S_IFREG && there.type !== 0) throw new UploadError('not-file')
            else if (expected && changedSince(expected, there)) throw new AskError({ kind: 'target', seen: { size: there.size, modifiedAt: there.modifiedAt } })
          }
          const overwrite = mode === 'overwrite'
          if (overwrite) {
            owner = server
            if (own.spoiled) throw new UploadError('folder')
          }
          if (partial) {
            temp = partial.temp || undefined
            // 덮어쓰기의 임시 파일인지는 놓인 곳이 말한다
            const guarded = isTempPath(parentOf(partial.temp))
            if (guarded) hold(server, parentOf(partial.temp))
            kept = await again(context, job.source, partial, guarded)
            if (kept) {
              // 앞부분이 같으니 지금 파일 전체를 올린다
              const { size, modifiedAt } = kept.local
              set({ ...partial, size, modifiedAt })
              context.grow(Math.max(0, size - job.source.size))
              if (size > job.source.size) {
                const free = await serverFree(session, folder)
                if (free !== undefined && free < size - partial.mark) throw new UploadError('disk-full')
              }
            } else {
              temp = undefined
              partial = undefined
            }
          } else if (accepted?.source) {
            const now = await localAttrs(job.source.path, job.source.follow === true)
            if (!sameStamp(accepted.source, now)) throw new AskError({ kind: 'source', seen: { size: now.size, modifiedAt: now.modifiedAt } })
          }
          if (!kept) temp = overwrite ? joinPath(await (holding ??= privateFolder(session, server, bound, root)), `infradesk-${randomBytes(12).toString('hex')}`) : tempName(folder)
          // 덮어쓸 것이 없어져 새 파일이 됐다. 0600인 임시 파일을 새로 올릴 때처럼. 여기서는 umask가 안 걸려서 남의 쓰기는 뺀다
          const restore = job.mode === 'overwrite' && !overwrite ? (windows ? 0o644 : (job.source.mode & 0o755) | 0o600) : partial?.mode
          const resume = kept && partial ? { ...kept, from: partial.mark, ...(restore !== undefined && { mode: restore }) } : undefined
          kept = undefined
          const size = await uploadFile({
            session,
            source: job.source,
            temp: temp!,
            mode: overwrite ? 0o600 : windows ? 0o666 : (job.source.mode & 0o777) | 0o600,
            private: overwrite,
            signal,
            chunk,
            slots,
            workers: uploadParallel,
            ...(resume && { resume }),
            ...(!overwrite && { guardFrom: resumeMin }),
            created: (made) => set({ temp: made.resumable ? temp! : '', mark: 0, size: made.size, modifiedAt: made.modifiedAt, ...(made.uid !== undefined && { uid: made.uid }), ...(made.mode !== undefined && { mode: made.mode }) }),
            progress: (bytes, mark) => {
              if (partial?.temp) {
                partial.mark = mark
                context.keep(partial)
              }
              progress((sent = bytes))
            }
          })
          const whole: Kept = { ...partial!, temp: temp!, mark: size, size }
          set(whole)
          if (mode === 'overwrite') {
            temp = undefined
            return cover(context, whole, target, expected, false)
          }
          const final = await place(session, temp!, folder, job.name, mode, context.trying)
          temp = undefined
          finished(final)
        } catch (error) {
          const failure = uploadError(session, error)
          const stopped = paused(signal) || session.dead
          if (error instanceof AskError) {
            // 덮어쓸 것이 바뀐 것은 올린 것을 둔다
            if (error.ask.kind === 'target') temp = undefined
            else set(undefined)
            throw error
          }
          if (error instanceof Interrupted) {
            temp = undefined
            throw error
          }
          if (stopped && partial && resumable(partial)) temp = undefined
          // 적게 옮긴 것은 임시 파일 없이 연 때의 값만. 덮다 만 것은 그대로
          else if (stopped && partial && !partial.replacing) set({ ...partial, temp: '', mark: 0 })
          else if (!stopped) set(undefined)
          // SFTP는 꽉 찬 것을 따로 알려주지 않는다. 남은 자리가 덜 보낸 것보다 적으면 그 때문이다(임시 파일을 지우기 전에 잰다)
          if (!stopped && failure instanceof UploadError && failure.kind === 'failed') {
            const free = await serverFree(session, folder)
            if (free === 0 || (free !== undefined && free < job.source.size - sent)) throw new UploadError('disk-full')
          }
          throw failure
        } finally {
          if (kept) {
            await session.closeHandle(kept.handle).catch(() => {})
            await kept.local.close()
          }
          if (temp && !(await removeTemp(session, temp))) remember(server.id, temp, bound)
        }
      },
      reason: reasonOf,
      failedMany: (count, reason) => `파일 ${count}개를 올리지 못했어요. ${reason}`
    }
  }

  /** 받는 쪽: 서버의 폴더. fold: 대소문자만 다른 이름이 같은 파일인 디스크 */
  function serverPlace(server: Server, fold: boolean): Place<LocalNode> {
    const key = (name: string): string => (fold ? name.normalize('NFC').toLowerCase() : name.normalize('NFC'))
    const seen = new Map<string, { size: number; modifiedAt: number }>()
    const add = (found: Map<string, Existing>, folder: string, name: string, kind: Existing['kind'], size: number, modifiedAt: number): void => {
      // NFC와 NFD 둘 다 있으면 우리가 쓸 이름(NFC)의 것
      if (found.has(key(name)) && name !== name.normalize('NFC')) return
      found.set(key(name), { name, kind })
      seen.set(joinPath(folder, name), { size: kind === 'file' ? size : 0, modifiedAt })
    }
    return {
      key,
      join: joinPath,
      name: (node) => node.name,
      info: async (folder, name) => seen.get(joinPath(folder, name)) ?? { size: 0, modifiedAt: 0 },
      // 앞뒤의 공백을 떼고 NFC로 적는다
      refused: (typed) => checkFileName(typed),
      entries: (folder, names) =>
        use(server, async (session) => {
          const list = await listFolder(session, folder, { entries: listEntries, ms: folderReadMaxMs, links: 0 })
          const found = new Map<string, Existing>()
          for (const entry of list.entries) add(found, folder, entry.name, entry.kind === 'file' || entry.kind === 'dir' ? entry.kind : 'other', entry.size, entry.modifiedAt)
          // 일부만 읽혔으면 넣으려는 이름은 하나씩 묻는다
          if (list.truncated) {
            for (const name of names) {
              if (found.has(key(name))) continue
              for (const form of new Set([name, name.normalize('NFD')])) {
                const attrs = await session.lstat(joinPath(folder, form)).catch((error: unknown) => {
                  if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
                  throw error
                })
                if (!attrs) continue
                const type = typeOf(attrs)
                const kind = type === S_IFDIR ? 'dir' : type === S_IFREG || type === 0 ? 'file' : 'other'
                add(found, folder, form, kind, whole(attrsOf(attrs)['size'], Number.MAX_SAFE_INTEGER), whole(attrsOf(attrs)['mtime'], 0xffffffff) * 1000)
                break
              }
            }
          }
          return found
        })
    }
  }

  /**
   * 올릴 폴더의 진짜 경로, 쓸 수 있는지, 대소문자를 가리는지. 임시 이름을 새로 만들어 보고 바로 지운다.
   * 맥의 디스크는 보통 대소문자를 가리지 않는다. 서버의 OS가 아니라 그 폴더에서 직접 본다
   */
  function probe(server: Server, folder: string): Promise<{ real: string; fold: boolean }> {
    return use(server, async (session) => {
      const real = await session.realpath(folder).catch((error: unknown) => Promise.reject(uploadError(session, error)))
      if (!isServerPath(real)) throw new UploadError('folder-gone')
      const attrs = await session.stat(real).catch((error: unknown) => Promise.reject(uploadError(session, error)))
      if (typeOf(attrs) !== S_IFDIR) throw new UploadError('folder-gone')
      const temp = tempName(real)
      try {
        const handle = await session.createTemp(temp).catch(async (error: unknown) => {
          const failure = uploadError(session, error)
          if (statusOf(error) === SFTP_STATUS.failure && (await freeOn(session, real)) === 0) throw new UploadError('disk-full')
          throw failure instanceof UploadError && failure.kind === 'failed' ? new UploadError('permission') : failure
        })
        if (Buffer.isBuffer(handle)) await session.closeHandle(handle)
        const fold = (await at(session, joinPath(real, baseName(temp).toUpperCase()))) !== undefined
        return { real, fold }
      } finally {
        if (!(await removeTemp(session, temp))) remember(server.id, temp, boundTo(server))
      }
    })
  }

  const prepare =
    (folder: string, paths: string[]): Prepare =>
    async (server, signal) => {
      try {
        const scanned = await scanLocal(paths, limits, signal)
        const { real, fold } = await probe(server, folder)
        const there = serverPlace(server, fold)
        const { planned, same } = await planNames(real, scanned.roots, there, { parallel: limits.parallel, signal })
        let files = 0
        let bytes = 0
        const count = (node: (typeof planned)[number]): void => {
          if (node.source.kind === 'file') {
            files++
            bytes += node.source.size
          }
          node.children.forEach(count)
        }
        planned.forEach(count)
        const bound = boundTo(server)
        /** 덮어써서 커지는 양. 옮겨 담을 때 원래 파일을 먼저 비우니 그만큼은 돌아온다 */
        let growth = 0
        return {
          ok: true,
          value: {
            value: { files, bytes, same, skipped: scanned.skipped },
            checkName: (key, name) => checkRename(planned, key, name, there).catch(() => '서버의 폴더를 읽지 못했어요'),
            resolve(answers) {
              const resolved = resolveAnswers(planned, answers, there)
              if (!resolved.ok) return resolved
              growth = resolved.items.flatMap((item) => item.files).reduce((sum, file) => sum + (file.mode === 'overwrite' ? Math.max(0, file.source.size - (file.replaces?.size ?? 0)) : 0), 0)
              return { ok: true, works: resolved.items.map((item) => work(bound, real, folder, item)) }
            },
            async room(works, pending) {
              const need = works.reduce((sum, one) => sum + one.sizes.reduce((all, size) => all + size, 0), 0) + growth + pending
              const space = await use(server, (session) => serverFree(session, real)).catch(() => undefined)
              if (space !== undefined && need > space) return fail('no-space', `서버의 공간이 ${gigabytes(need - space)} 모자라요`)
              return { ok: true, value: undefined }
            }
          }
        }
      } catch (error) {
        if (error instanceof TooMany) return fail('too-many', '파일이 너무 많아요. 나눠서 올려 주세요')
        if (error instanceof BadName) return fail('invalid-name', error.message)
        if (error instanceof SourceError) return fail(error.kind === 'gone' ? 'not-found' : 'failed', reasonOf(error))
        if (error instanceof UploadError) {
          if (error.kind === 'permission') return fail('permission', '이 폴더에 쓸 권한이 없어요')
          if (error.kind === 'folder-gone') return fail('not-found', reasons(computerName(platform().os))['folder-gone'])
          if (error.kind === 'disk-full') return fail('no-space', reasons(computerName(platform().os))['disk-full'])
          if (error.kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
        }
        const kind = error instanceof FileError ? error.kind : 'failed'
        if (kind === 'permission') return fail('permission', '서버의 폴더를 읽을 권한이 없어요')
        if (kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
        return fail('failed', '서버의 폴더를 읽지 못했어요')
      }
    }

  /** 그 서버에 지울 것을 적어 둔 게 있다 */
  const leftOn = (serverId: string): boolean => Boolean(left.get(serverId)?.size || spent.get(serverId)?.size)

  return {
    prepare,
    restore: (plan: UploadPlan, paths: (string | null)[]): Work => work(plan.bound, plan.root, plan.folder, plan.item, paths),
    /** 적어 둘 것. 지운 서버의 것은 뺀다 */
    kept(): KeptTemps {
      const entries = (map: Map<string, Map<string, Bound>>): KeptTemps['left'] => [...map].filter(([serverId, paths]) => paths.size && data.servers.get(serverId)).map(([serverId, paths]) => [serverId, [...paths]])
      return { left: entries(left), spent: [...entries(spent), ...entries(using)], unsure: replacer.unsure().filter(([serverId]) => data.servers.get(serverId)) }
    },
    restoreKept(saved: KeptTemps): void {
      for (const [serverId, paths] of saved.left) for (const [path, bound] of paths) remember(serverId, path, bound)
      for (const [serverId, paths] of saved.spent) for (const [path, bound] of paths) note(spent, serverId, path, bound)
      replacer.restore(saved.unsure)
    },
    tidy,
    leftOn,
    replacer,
    closeAll: replacer.closeAll
  }
}

// 다운로드: 서버에서 훑고, 받는 폴더와 견주고, 파일을 받아 이름을 준다
import { constants, rmSync } from 'node:fs'
import { chmod, lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { Server } from '../../../../shared/models/server'
import { fail } from '../../../../shared/rules/serverRules'
import { localKey, localName } from '../../../../shared/rules/localName'
import { computerName, type Os } from '../../../../shared/config/os'
import { checkFileName } from '../../../../shared/rules/fileName'
import { resumeMinBytes, resumeTailBytes, transferChunkBytes, transferFolderParallel, transferMaxDepth, transferMaxEntries, transferReadParallel, transferReserveBytes, transferSpaceCheckBytes, transferUnknownMaxBytes, transferUnknownTotalBytes } from '../../../config/transfer'
import { entriesIn, freeBytes, infoOf, LocalError, localError, openFolder, type LocalFailure } from '../../../localFiles/downloadFolder'
import { createPart, makeFolder, place, removePart } from '../../../localFiles/partFile'
import { headHash } from '../../../localFiles/hash'
import { createMarker, type Marker } from '../../../localFiles/quarantine'
import { openSource } from '../../../localFiles/source'
import { expandPath } from '../../../system/paths'
import { platform } from '../../../system/platform'
import type { DataService } from '../../../store/dataService'
import { FileError } from '../../files/list'
import { checkRename, planNames, resolveAnswers, whereOf, type Item, type Place } from '../names'
import { gigabytes, type FileContext, type Prepare, type Queue, type Work } from '../queue'
import type { Recorder } from '../../../log/record'
import { changedSince, type Stamp } from '../../../../shared/rules/changed'
import type { Partial as Kept } from '../resume/ledger'
import { remoteHash } from '../resume/remoteHash'
import { AskError, paused, Interrupted } from '../resume/signals'
import { looksSent, sameStamp, verify } from '../resume/verify'
import { PART_NAME } from './plan'
import { DownloadError, downloadFile, type Begun, type DownloadFailure, type Opened } from './file'
import { scan, TooMany, type RemoteNode, type Scanned, type ScanLimits } from './scan'
import type { Admin } from '../../admin/admin'
import { adminRoute } from '../../admin/route'
import { SudoError } from '../../admin/sudo'

export interface DownloadOptions {
  data: DataService
  use: Queue['use']
  log: Recorder
  resumeMin?: number
  resumeTail?: number
  /** 도중인 임시 파일을 적어 두어 다음에 이어 받을 수 있다. 없으면 끌 때 모두 지운다 */
  keepParts?: boolean
  /** 설정의 '~/'를 푸는 홈. 시험은 임시 폴더 */
  home: () => string
  /** 아래는 시험에서 작은 값을 쓴다 */
  chunk?: number
  parallel?: number
  unknownMax?: number
  unknownTotal?: number
  reserve?: number
  spaceCheck?: number
  scanLimits?: Partial<ScanLimits>
  free?: (folder: string) => Promise<number>
  makePart?: typeof createPart
  /** 받은 파일에 "인터넷에서 받음" 표시를 붙인다. 시험에서 바꿔 끼운다 */
  marker?: Marker
  /** 관리자 권한. 없으면 지금 계정으로만 */
  admin?: Admin
}

const FOLDER_MESSAGES: Record<'folder-missing' | 'folder-denied', string> = {
  'folder-missing': '다운로드 폴더가 없어요. 설정에서 다시 골라 주세요',
  'folder-denied': '다운로드 폴더에 쓸 수 없어요. 폴더의 권한을 확인해 주세요'
}

const reasons = (pc: string): Record<DownloadFailure | LocalFailure, string> => ({
  permission: '권한이 없어서 받지 못했어요',
  'not-found': '서버에서 없어졌어요',
  'not-regular': '받을 수 없는 종류의 파일이에요',
  shrunk: '받는 동안 서버의 파일이 짧아졌어요',
  'too-big': '크기를 알 수 없는 파일이 너무 커요',
  'too-much': '크기를 알 수 없는 파일이 합쳐서 너무 커요',
  grown: `서버의 파일이 커져서 받지 않았어요. 이 ${pc}의 공간이 모자라요`,
  'low-space': `이 ${pc}의 공간이 모자라서 멈췄어요`,
  cancelled: '취소했어요',
  disconnected: '연결이 끊겨서 멈췄어요',
  failed: '받지 못했어요',
  'folder-missing': '받는 폴더가 없어졌어요',
  'folder-denied': `이 ${pc}의 폴더에 쓸 수 없어요`,
  unsafe: '받는 폴더 밖을 가리키는 링크가 있어서 받지 않았어요',
  exists: '그사이 같은 이름이 생겨서 받지 않았어요',
  'not-file': '링크나 폴더라서 덮어쓰지 않았어요',
  changed: '그사이 파일이 바뀌어서 덮어쓰지 않았어요',
  'disk-full': `이 ${pc}의 디스크가 꽉 찼어요`
})

/** 여러 파일의 줄은 '…개를 받지 못했어요' 뒤에 까닭만 붙인다. 파일 하나짜리 줄의 말이 그것을 되풀이하는 것만 */
const shortReasons = (pc: string): Partial<Record<DownloadFailure | LocalFailure, string>> => ({
  permission: '권한이 없어요',
  grown: `서버의 파일이 커졌고 이 ${pc}의 공간이 모자라요`,
  failed: '',
  unsafe: '받는 폴더 밖을 가리키는 링크가 있어요',
  exists: '그사이 같은 이름이 생겼어요'
})

const failedMany = (count: number, reason: string): string => {
  const pc = computerName(platform().os)
  const all = reasons(pc)
  const short = shortReasons(pc)
  const kind = (Object.keys(short) as (keyof typeof short)[]).find((one) => all[one] === reason)
  return [`파일 ${count}개를 받지 못했어요`, kind === undefined ? reason : short[kind]].filter(Boolean).join('. ')
}

const reasonOf = (error: unknown): string => {
  const REASONS = reasons(computerName(platform().os))
  if (error instanceof DownloadError) return REASONS[error.kind]
  return REASONS[error instanceof LocalError ? error.kind : localError(error).kind]
}

/** 받는 쪽: 이 PC의 폴더 */
function localPlace(os: Os): Place<RemoteNode> {
  return {
    entries: (folder) => entriesIn(folder),
    join,
    info: infoOf,
    name: (node) => localName(node.name, os),
    key: localKey,
    // 그대로 쓸 수 있는 이름만
    refused(typed) {
      const checked = checkFileName(typed)
      if (!checked.ok) return { message: checked.message }
      if (localName(checked.name, os) !== checked.name) return { message: `이 ${computerName(os)}에서 쓸 수 없는 이름이에요` }
      return { name: checked.name }
    }
  }
}

/** 다시 만들 때 쓰는 줄의 계획 */
export interface DownloadPlan {
  direction: 'download'
  root: string
  item: Item<RemoteNode>
}

/** 우리가 만든 임시 파일만 지운다: 이름 모양, 보통 파일, 부모의 진짜 경로가 받는 폴더 안 */
export async function removeKeptPart(root: string, path: string): Promise<void> {
  if (!PART_NAME.test(basename(path))) return
  const found = await lstat(path).catch(() => undefined)
  if (!found?.isFile()) return
  const parent = await realpath(dirname(path)).catch(() => undefined)
  if (parent !== undefined && (parent === root || parent.startsWith(root.endsWith(sep) ? root : root + sep))) await unlink(path).catch(() => {})
}

/** 이 PC의 파일 앞 length만큼의 해시. 링크는 따라가지 않는다. 못 읽으면 undefined */
async function fileHash(path: string, length: number, signal: AbortSignal): Promise<string | undefined> {
  const file = await openSource(path, { follow: false }).catch(() => undefined)
  if (!file) return undefined
  try {
    return await headHash((buffer, size, position) => file.read(buffer, size, position), length, signal)
  } finally {
    await file.close()
  }
}

const stampAt = async (path: string): Promise<(Stamp & { file: boolean }) | undefined> => {
  const found = await lstat(path).catch(() => undefined)
  return found && { file: found.isFile(), size: found.size, modifiedAt: Math.floor(found.mtimeMs) }
}

/** 지난번의 임시 파일을 링크를 따라가지 않고 열어, 우리가 쓰던 그것인지 본다 */
async function openKept(partial: Kept): Promise<FileHandle | undefined> {
  if (!PART_NAME.test(basename(partial.temp))) return undefined
  const file = await open(partial.temp, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined)
  if (!file) return undefined
  const found = await file.stat().catch(() => undefined)
  const mine = found?.isFile() && (partial.uid === undefined || found.uid === partial.uid) && (!platform().hasFileModes || (found.mode & 0o022) === 0) && found.size >= partial.mark
  if (mine) return file
  await file.close().catch(() => {})
  return undefined
}

export function createDownloads({ data, use, resumeMin = resumeMinBytes, resumeTail = resumeTailBytes, keepParts = false, home, chunk = transferChunkBytes, parallel = transferReadParallel, unknownMax = transferUnknownMaxBytes, unknownTotal = transferUnknownTotalBytes, reserve = transferReserveBytes, spaceCheck = transferSpaceCheckBytes, scanLimits, free = freeBytes, makePart = createPart, marker = createMarker(), admin }: DownloadOptions) {
  const limits: ScanLimits = { entries: transferMaxEntries, depth: transferMaxDepth, parallel: transferFolderParallel, ...scanLimits }
  /** 임시 파일마다 이어 받을 수 있는지. 앱이 꺼질 때 못 이을 것은 지운다 */
  const temps = new Map<string, { root: string; keeps: () => boolean }>()

  function work(root: string, item: Item<RemoteNode>, elevated: boolean, restored?: (string | null)[]): Work {
    let asRoot = elevated
    restored?.forEach((path, n) => {
      if (path !== null && item.folders[n]) item.folders[n].path = path
    })
    /** 폴더를 한 번 만들어 봤다. 다시 만들 때는 안의 것이 있을 수 있다 */
    let tried = restored !== undefined
    const plan: DownloadPlan = { direction: 'download', root, item }
    /** 이 줄에서 크기를 0이라고 한 파일로 받은 양과, 다음에 남은 공간을 볼 곳 */
    const unknown = { total: 0, next: spaceCheck }
    const made: Work = {
      direction: 'download',
      name: item.name,
      isFolder: item.isFolder,
      ...(item.skipped && { skipped: item.skipped }),
      ...(asRoot && { admin: true as const }),
      elevate: () => void (asRoot = true),
      denied: (error) => (error instanceof DownloadError || error instanceof LocalError ? error.kind === 'permission' : false),
      sizes: item.files.map((file) => file.source.size),
      slots: { per: 'channel', count: parallel, chunk },
      plan,
      folderPaths: () => item.folders.map((folder) => folder.path ?? null),
      async ready(_hands, remaining) {
        const pc = computerName(platform().os)
        if ((await openFolder(root).catch(() => undefined)) !== root) return '받는 폴더가 없어요. 외장 디스크면 연결한 뒤 다시 이어 받아 주세요'
        const space = await free(root).catch(() => undefined)
        if (space !== undefined && remaining > space) return `이 ${pc}의 공간이 ${gigabytes(remaining - space)} 모자라요`
        return undefined
      },
      discard(_server, partial) {
        temps.delete(partial.temp)
        if (partial.temp) void removeKeptPart(root, partial.temp)
      },
      async folders(_hands, signal, named) {
        const redo = tried
        tried = true
        // macOS는 앱(폴더)을 열 때 폴더의 표시를 본다
        const mark = data.settings.get().files.markDownloads ? async (path: string) => void ((await marker(path)) && (made.marked = true)) : undefined
        for (const folder of item.folders) {
          if (signal.aborted) return
          // 이어 할 때는 앞에서 만든 그 폴더에
          const parent = folder.parent?.path ?? root
          const again = folder.path !== undefined
          const reused = again || (redo && folder.parent !== undefined)
          // 있던 폴더에 합치는 것은 우리가 만든 것이 아니다
          folder.path = await makeFolder(root, parent, again ? basename(folder.path!) : folder.name, reused ? 'merge' : folder.mode, asRoot, folder.source.mode, mark, reused && folder.mode !== 'merge')
          if (!folder.parent) {
            made.path = folder.path
            named(basename(folder.path))
          }
        }
      },
      async file(index, context) {
        const { session, signal, progress, grow, pending, named, slots, interrupted, accepted } = context
        const job = item.files[index]!
        const folder = job.folder?.path ?? root
        const expected = accepted?.target ?? job.replaces
        /** 지금 적어 둔 것. 옮기는 동안 watermark를 고친다 */
        let partial: Kept | undefined = context.partial && { ...context.partial }
        const set = (next: Kept | undefined): void => context.keep((partial = next))
        /** 다 쓰지 않았거나 지울 임시 파일 */
        let temp: string | undefined
        /** 서버의 파일을 연 때의 것 */
        let opened: { size: number; modifiedAt: number; mode?: number } | undefined
        /** 크기를 모르는 파일에서 받은 양 */
        let unsizedBytes = 0
        const finished = (final: string): void => {
          if (!job.folder) {
            made.path = final
            named(basename(final))
          }
        }
        /**
         * 끊겼다 이어 하는 줄: 받는 쪽의 그 이름이 우리가 넣은 것이면 그 경로. 크기와 때에 더해 내용까지 본다.
         * sentHash: 우리가 받은(받았을) 내용의 해시. 못 재면 우리 것이 아니다
         */
        const arrived = async (sent: Stamp, sentHash: () => Promise<string | undefined>): Promise<string | undefined> => {
          if (!interrupted) return undefined
          const path = join(folder, context.tried ?? job.name)
          const there = await stampAt(path)
          const ours = there?.file && looksSent(there, sent) && (job.mode !== 'overwrite' || !expected || changedSince(expected, there))
          if (!ours) return undefined
          const [found, mine] = await Promise.all([fileHash(path, sent.size, signal), sentHash()])
          return found !== undefined && found === mine ? path : undefined
        }
        try {
          // 이름을 주고 적기 전에 꺼졌다
          if (partial && !(partial.temp && (await lstat(partial.temp).catch(() => undefined)))) {
            const final = await arrived(partial, () => remoteHash({ hands: context.hands, signal }, job.source.path, partial!.size))
            if (final) {
              progress(partial.size)
              return finished(final)
            }
          }
          temp = await downloadFile({
            session,
            path: job.source.path,
            follow: job.source.follow === true,
            root,
            folder,
            signal,
            chunk,
            slots,
            workers: parallel,
            unknownMax,
            // 서버가 말한 크기를 믿고 끝없이 채우지 않게
            async claim(size) {
              // 줄어든 것도 막대에 옮긴다
              const extra = size - job.source.size
              grow(extra)
              if (extra > 0 && (await free(root)) - pending() < reserve) throw new DownloadError('grown')
            },
            async more(bytes) {
              if ((unknown.total += bytes) > unknownTotal) throw new DownloadError('too-much')
              grow((unsizedBytes += bytes))
              if (unknown.total < unknown.next) return
              if ((await free(root)) < reserve) throw new DownloadError('low-space')
              unknown.next = unknown.total + spaceCheck
            },
            async begin(found) {
              opened = found
              const now = { size: found.size, modifiedAt: found.modifiedAt }
              const bits = found.mode !== undefined && { mode: found.mode }
              if (partial) {
                const begun = await again(context, root, job.source.path, found, partial)
                if (begun) {
                  set({ ...partial, size: begun.size, modifiedAt: begun.modifiedAt, ...bits })
                  return begun
                }
              } else if (accepted?.source && !sameStamp(accepted.source, now)) throw new AskError({ kind: 'source', seen: now })
              // 버린 지난 것의 값으로 새 임시 파일을 남기지 않는다
              if (partial) set(undefined)
              const fresh = await makePart(root, folder, (path) => {
                temps.set(path, { root, keeps: () => partial !== undefined && resumable(partial) })
                return () => void temps.delete(path)
              })
              temp = fresh.path
              if (found.size > 0) set({ temp: fresh.path, mark: 0, ...now, uid: (await fresh.file.stat()).uid, ...bits })
              else set(undefined)
              return { ...fresh, from: 0, ...now }
            },
            // 끊겨서 그만둔 것은 이어 받을 수 있으면 둔다
            keeps: () => (paused(signal) || session.dead) && partial !== undefined && resumable(partial),
            progress(received, mark) {
              if (partial) {
                partial.mark = mark
                context.keep(partial)
              }
              progress(received)
            }
          })
          if (signal.aborted) return
          // 방금 연 때의 권한이 먼저다. restricted는 앞의 판이 적은 '주인만 읽던 파일'
          const server = partial?.restricted ? 0o600 : (opened?.mode ?? partial?.mode)
          const sent: Stamp = partial ?? opened!
          if (partial) set({ ...partial, mark: partial.size })
          const done = await arrived(sent, () => fileHash(temp!, sent.size, signal))
          if (done) return finished(done)
          let marked = false
          // 설정은 끝나는 파일마다 본다
          const mark = data.settings.get().files.markDownloads
            ? async (path: string): Promise<void> => {
                marked = await marker(path)
                // 붙이는 동안 취소했거나 멈췄으면 이름을 주지 않는다
                if (signal.aborted) throw new DownloadError('cancelled')
              }
            : undefined
          try {
            finished(await place(root, temp, folder, job.name, job.mode, { expected, server, ...(asRoot && { onlyMine: true }), mark, trying: context.trying }))
            if (marked) made.marked = true
          } catch (error) {
            if (!(error instanceof LocalError && error.kind === 'changed') || !partial) throw error
            const there = await stampAt(join(folder, job.name))
            // 답을 기다리는 동안 나만 읽게
            await chmod(temp, 0o600).catch(() => {})
            throw new AskError({ kind: 'target', seen: { size: there?.size ?? 0, modifiedAt: there?.modifiedAt ?? 0 } })
          }
        } catch (error) {
          const stopped = paused(signal) || session.dead
          if (error instanceof Interrupted) temp = undefined
          else if (error instanceof AskError) {
            // 덮어쓸 것이 바뀐 것은 받은 것을 둔다. 보낼 것이 바뀐 것은 처음부터다
            if (error.ask.kind === 'target') temp = undefined
            else set(undefined)
          } else if (stopped && partial && resumable(partial)) temp = undefined
          // 적게 옮긴 것은 임시 파일 없이 연 때의 값만
          else if (stopped && partial) set({ ...partial, temp: '', mark: 0 })
          else set(undefined)
          throw error
        } finally {
          if (temp) {
            await removePart(temp)
            temps.delete(temp)
          }
        }
      },
      where: (index) => whereOf(item, index),
      reason: reasonOf,
      failedMany
    }
    return made
  }

  const resumable = (partial: Kept): boolean => partial.temp !== '' && partial.mark > 0 && (partial.mark >= resumeMin || partial.mark === partial.size)

  /** 지난번의 임시 파일에 이어 받는다. 처음부터면 undefined, 물어야 하면 던진다 */
  async function again(context: FileContext, root: string, path: string, remote: Opened, partial: Kept): Promise<Begun | undefined> {
    const { signal, hands, checking } = context
    let file: FileHandle | undefined
    const local = (buffer: Buffer, length: number, position: number): Promise<number> => file!.read(buffer, 0, length, position).then((got) => got.bytesRead)
    let used = false
    try {
      const verdict = await verify({
        partial,
        source: remote,
        min: resumeMin,
        async temp() {
          file = await openKept(partial)
          if (!file) return false
          checking(true)
          const length = Math.min(resumeTail, partial.mark)
          const [mine, theirs] = [Buffer.alloc(length), Buffer.alloc(length)]
          const [got, said] = await Promise.all([file.read(mine, 0, length, partial.mark - length), remote.read(theirs, length, partial.mark - length)])
          return got.bytesRead === length && said === length && mine.equals(theirs)
        },
        async prefix() {
          const [theirs, mine] = await Promise.all([remoteHash({ hands, signal }, path, partial.mark), headHash(local, partial.mark, signal)])
          return theirs !== undefined && theirs === mine
        }
      })
      if (signal.aborted) throw new DownloadError('cancelled')
      if (verdict.do === 'resume') {
        await file!.truncate(partial.mark)
        temps.set(partial.temp, { root, keeps: () => resumable(partial) })
        used = true
        // 앞부분이 같으니 지금 파일 전체를 받는다(remote는 지금 연 것)
        return { path: partial.temp, file: file!, from: partial.mark, size: remote.size, modifiedAt: remote.modifiedAt }
      }
      // 확인하다 끊긴 것은 다음에 다시 본다
      await context.session.realpath('.').catch(() => {})
      if (context.session.dead) throw new DownloadError('disconnected')
      if (partial.temp) await removeKeptPart(dirname(partial.temp), partial.temp)
      context.progress(0)
      if (verdict.do === 'ask') throw new AskError(verdict.ask)
      return undefined
    } finally {
      checking(false)
      if (!used) await file?.close().catch(() => {})
    }
  }

  /**
   * 고른 것을 훑는다. 권한에 막힌 것이 있으면, 묻지 않고 할 수 있는 서버는 처음부터 root로 다시 훑고
   * 비밀번호가 필요하면 읽을 수 있는 것만 주며 needsAdmin을 붙인다. 관리자 권한을 못 쓰는 서버는 그대로
   */
  async function look(server: Server, paths: string[], signal: AbortSignal, asAdmin: boolean): Promise<{ scanned: Scanned; admin?: true; needsAdmin?: true }> {
    return use(server, async (session, connection) => {
      const asRoot = async (): Promise<{ scanned: Scanned; admin: true }> => {
        if (!admin) throw new FileError('permission')
        try {
          return { scanned: await admin.use(server, connection, (root) => scan(root.session, paths, limits, signal, true)), admin: true }
        } catch (error) {
          if (!(error instanceof SudoError)) throw error
          throw new FileError(error.kind === 'need-password' || error.kind === 'wrong' ? 'need-admin' : 'no-admin')
        }
      }
      if (asAdmin) return asRoot()
      const scanned = await scan(session, paths, limits, signal, admin !== undefined)
      if (!admin || scanned.deniedAt === undefined) return { scanned }
      const probe = await adminRoute(admin, server, session, connection, scanned.deniedAt).catch(() => undefined)
      if (!probe) {
        if (scanned.refused) throw new FileError('permission')
        return { scanned }
      }
      if (probe.sudo === 'nopass' || admin.ready(server, connection)) return asRoot()
      const readable = scanned.roots.filter((node) => !node.locked)
      if (!readable.length) throw new FileError('need-admin')
      const locked = scanned.roots.length - readable.length + scanned.refused
      return { scanned: { ...scanned, roots: readable, skipped: { ...scanned.skipped, denied: scanned.skipped.denied + locked } }, needsAdmin: true }
    })
  }

  const prepare =
    (paths: string[]): Prepare =>
    async (server: Server, signal: AbortSignal, asAdmin = false) => {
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
        const { scanned, admin: asRoot, needsAdmin } = await look(server, [...new Set(paths)], signal, asAdmin)
        const at = localPlace(platform().os)
        const { planned, same } = await planNames(root, scanned.roots, at)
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
        return {
          ok: true,
          value: {
            value: { files, bytes, same, skipped: scanned.skipped, ...(asRoot && { admin: asRoot }), ...(needsAdmin && { needsAdmin }) },
            checkName: (key, name) => checkRename(planned, key, name, at).catch((error: unknown) => reasonOf(error)),
            resolve(answers) {
              const resolved = resolveAnswers(planned, answers, at)
              return resolved.ok ? { ok: true, works: resolved.items.map((item) => work(root, item, asRoot === true)) } : resolved
            },
            async room(works, pending) {
              const need = works.reduce((sum, one) => sum + one.sizes.reduce((all, size) => all + size, 0), 0)
              let space: number
              try {
                space = await free(root)
              } catch {
                return fail('folder-missing', FOLDER_MESSAGES['folder-missing'])
              }
              if (need + pending > space) return fail('no-space', `이 ${computerName(platform().os)}의 공간이 ${gigabytes(need + pending - space)} 모자라요`)
              return { ok: true, value: undefined }
            }
          }
        }
      } catch (error) {
        if (error instanceof TooMany) return fail('too-many', '파일이 너무 많거나 폴더를 읽는 데 너무 오래 걸려요. 나눠서 받아 주세요')
        if (error instanceof LocalError) return fail(error.kind, reasonOf(error))
        const kind = error instanceof FileError ? error.kind : 'failed'
        if (kind === 'permission' || kind === 'need-admin' || kind === 'no-admin') return fail(kind === 'need-admin' ? 'need-admin' : 'permission', reasons(computerName(platform().os)).permission)
        if (kind === 'not-found') return fail('not-found', reasons(computerName(platform().os))['not-found'])
        if (kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
        return fail('failed', '서버의 파일을 읽지 못했어요')
      }
    }

  return {
    prepare,
    restore: (plan: DownloadPlan, paths: (string | null)[], asRoot: boolean): Work => work(plan.root, plan.item, asRoot, paths),
    /** 지금 있는 임시 파일. 강제로 꺼지면 적어 둔 것만 지운다 */
    parts: (): [string, string][] => [...temps].map(([path, { root }]) => [root, path]),
    closeAll(): void {
      for (const [temp, { keeps }] of temps) {
        if (keepParts && keeps()) continue
        try {
          rmSync(temp, { force: true })
        } catch {
          // 지우지 못해도 끄는 것은 막지 않는다
        }
      }
    }
  }
}

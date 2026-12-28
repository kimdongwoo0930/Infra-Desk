// 다운로드: 서버에서 훑고, 받는 폴더와 견주고, 파일을 받아 이름을 준다
import { rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Server } from '../../../../shared/models/server'
import { fail } from '../../../../shared/rules/serverRules'
import { localKey, localName } from '../../../../shared/rules/localName'
import { computerName, type Os } from '../../../../shared/config/os'
import { checkFileName } from '../../../../shared/rules/fileName'
import { transferChunkBytes, transferFolderParallel, transferMaxDepth, transferMaxEntries, transferReadParallel, transferReserveBytes, transferSpaceCheckBytes, transferUnknownMaxBytes, transferUnknownTotalBytes } from '../../../config/transfer'
import { entriesIn, freeBytes, infoOf, LocalError, localError, openFolder, type LocalFailure } from '../../../localFiles/downloadFolder'
import { makeFolder, place, removePart } from '../../../localFiles/partFile'
import { expandPath } from '../../../system/paths'
import { platform } from '../../../system/platform'
import type { DataService } from '../../../store/dataService'
import { FileError } from '../../files/list'
import type { Session } from '../../files/session'
import { checkRename, planNames, resolveAnswers, whereOf, type Item, type Place } from '../names'
import { gigabytes, type Prepare, type Queue, type Work } from '../queue'
import { DownloadError, downloadFile, type DownloadFailure } from './file'
import { scan, TooMany, type RemoteNode, type ScanLimits } from './scan'

export interface DownloadOptions {
  data: DataService
  use: Queue['use']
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

export function createDownloads({ data, use, home, chunk = transferChunkBytes, parallel = transferReadParallel, unknownMax = transferUnknownMaxBytes, unknownTotal = transferUnknownTotalBytes, reserve = transferReserveBytes, spaceCheck = transferSpaceCheckBytes, scanLimits, free = freeBytes }: DownloadOptions) {
  const limits: ScanLimits = { entries: transferMaxEntries, depth: transferMaxDepth, parallel: transferFolderParallel, ...scanLimits }
  /** 받고 있는 임시 파일. 앱이 꺼질 때 지운다 */
  const temps = new Set<string>()

  function work(root: string, item: Item<RemoteNode>): Work {
    /** 이 줄에서 크기를 0이라고 한 파일로 받은 양과, 다음에 남은 공간을 볼 곳 */
    const unknown = { total: 0, next: spaceCheck }
    const made: Work = {
      direction: 'download',
      name: item.name,
      isFolder: item.isFolder,
      ...(item.skipped && { skipped: item.skipped }),
      sizes: item.files.map((file) => file.source.size),
      slots: { per: 'channel', count: parallel, chunk },
      async folders(_session, signal, named) {
        for (const folder of item.folders) {
          if (signal.aborted) return
          folder.path = await makeFolder(root, folder.parent?.path ?? root, folder.name, folder.mode)
          if (!folder.parent) {
            made.path = folder.path
            named(basename(folder.path))
          }
        }
      },
      async file(index, { session, signal, progress, grow, pending, named, slots }) {
        const job = item.files[index]!
        const folder = job.folder?.path ?? root
        let temp: string | undefined
        let restricted = false
        try {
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
            restricted: () => (restricted = true),
            // 서버가 말한 크기를 믿고 끝없이 채우지 않게
            async claim(size) {
              const extra = size - job.source.size
              if (extra <= 0) return
              grow(extra)
              if ((await free(root)) - pending() < reserve) throw new DownloadError('grown')
            },
            async more(bytes) {
              if ((unknown.total += bytes) > unknownTotal) throw new DownloadError('too-much')
              grow(bytes)
              if (unknown.total < unknown.next) return
              if ((await free(root)) < reserve) throw new DownloadError('low-space')
              unknown.next = unknown.total + spaceCheck
            },
            temp: (path) => temps.add((temp = path)),
            progress
          })
          if (signal.aborted) return
          const final = await place(root, temp, folder, job.name, job.mode, { expected: job.replaces, restricted })
          if (!job.folder) {
            made.path = final
            named(basename(final))
          }
        } finally {
          if (temp) {
            await removePart(temp)
            temps.delete(temp)
          }
        }
      },
      where: (index) => whereOf(item, index),
      reason: reasonOf,
      failedMany: (count, reason) => `파일 ${count}개를 받지 못했어요. ${reason}`
    }
    return made
  }

  const prepare =
    (paths: string[]): Prepare =>
    async (server: Server, signal: AbortSignal) => {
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
        const scanned = await use(server, (session: Session) => scan(session, [...new Set(paths)], limits, signal))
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
            value: { files, bytes, same, skipped: scanned.skipped },
            checkName: (key, name) => checkRename(planned, key, name, at).catch((error: unknown) => reasonOf(error)),
            resolve(answers) {
              const resolved = resolveAnswers(planned, answers, at)
              return resolved.ok ? { ok: true, works: resolved.items.map((item) => work(root, item)) } : resolved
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
        if (kind === 'permission') return fail('permission', reasons(computerName(platform().os)).permission)
        if (kind === 'not-found') return fail('not-found', reasons(computerName(platform().os))['not-found'])
        if (kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
        return fail('failed', '서버의 파일을 읽지 못했어요')
      }
    }

  return {
    prepare,
    closeAll(): void {
      for (const temp of temps) {
        try {
          rmSync(temp, { force: true })
        } catch {
          // 지우지 못해도 끄는 것은 막지 않는다
        }
      }
    }
  }
}

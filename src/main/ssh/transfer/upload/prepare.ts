// 올릴 것을 훑고 서버의 폴더와 견준다
import { computerName } from '../../../../shared/config/os'
import type { Server } from '../../../../shared/models/server'
import { checkFileName } from '../../../../shared/rules/fileName'
import { isServerPath, joinPath } from '../../../../shared/rules/path'
import { fail } from '../../../../shared/rules/serverRules'
import { folderReadMaxMs } from '../../../config/serverFiles'
import { SourceError } from '../../../localFiles/source'
import { platform } from '../../../system/platform'
import type { Admin } from '../../admin/admin'
import { adminRoute } from '../../admin/route'
import { SudoError } from '../../admin/sudo'
import { boundTo, type Bound } from '../../files/bound'
import { adminHands } from '../hands'
import type { Session } from '../../files/session'
import { rootFolder, seenUnsafe } from './rooted'
import { unsafeReason } from '../../admin/resolve'
import { attrsOf, FileError, listFolder, whole } from '../../files/list'
import { removeTemp } from '../../files/save'
import { SFTP_STATUS } from '../../files/session'
import { S_IFDIR, S_IFREG, TooMany, type ScanLimits } from '../download/scan'
import { checkRename, planNames, resolveAnswers, type Existing, type Item, type Place } from '../names'
import { gigabytes, type Prepare, type Queue, type Work } from '../queue'
import { uploadError, UploadError } from './file'
import { reasonOf, reasons } from './reasons'
import { at, baseName, freeOn, statusOf, tempName, typeOf } from './remote'
import { BadName, scanLocal, type LocalNode } from './scan'
import type { Temps } from './temps'

export interface PrepareDeps {
  use: Queue['use']
  limits: ScanLimits
  listEntries: number
  serverFree: typeof freeOn
  temps: Temps
  work: (bound: Bound, root: string, folder: string, item: Item<LocalNode>, elevated: boolean) => Work
  admin?: Admin
}

export function createPrepare({ use, limits, listEntries, serverFree, temps, work, admin }: PrepareDeps) {
  const { remember } = temps

  /** 서버를 보는 손. 관리자면 root의 SFTP다 */
  type Look = <T>(work: (session: Session) => Promise<T>) => Promise<T>
  const asUser = (server: Server): Look => (look) => use(server, (session) => look(session))
  const asRoot = (server: Server): Look => (look) => use(server, (_session, connection) => admin!.use(server, connection, (root) => look(root.session)))

  /** 받는 쪽: 서버의 폴더. fold: 대소문자만 다른 이름이 같은 파일인 디스크 */
  function serverPlace(look: Look, fold: boolean): Place<LocalNode> {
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
        look(async (session) => {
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
  async function realFolder(session: Session, folder: string): Promise<string> {
    const real = await session.realpath(folder).catch((error: unknown) => Promise.reject(uploadError(session, error)))
    if (!isServerPath(real)) throw new UploadError('folder-gone')
    const attrs = await session.stat(real).catch((error: unknown) => Promise.reject(uploadError(session, error)))
    if (typeOf(attrs) !== S_IFDIR) throw new UploadError('folder-gone')
    return real
  }

  /** 임시 이름을 새로 만들어 보고 바로 지운다. 돌려주는 것은 대소문자를 가리지 않는 디스크인지 */
  async function tryCreate(server: Server, session: Session, real: string, bound: Bound): Promise<boolean> {
    const temp = tempName(real)
    try {
      const handle = await session.createTemp(temp).catch(async (error: unknown) => {
        const failure = uploadError(session, error)
        if (statusOf(error) === SFTP_STATUS.failure && (await freeOn(session, real)) === 0) throw new UploadError('disk-full')
        throw failure instanceof UploadError && failure.kind === 'failed' ? new UploadError('permission') : failure
      })
      if (Buffer.isBuffer(handle)) await session.closeHandle(handle)
      return (await at(session, joinPath(real, baseName(temp).toUpperCase()))) !== undefined
    } finally {
      if (!(await removeTemp(session, temp))) remember(server.id, temp, bound)
    }
  }

  function probe(server: Server, folder: string): Promise<{ real: string; fold: boolean }> {
    return use(server, async (session) => {
      const real = await realFolder(session, folder)
      return { real, fold: await tryCreate(server, session, real, boundTo(server)) }
    })
  }

  /**
   * 로그인한 사용자가 못 쓰는 폴더. 관리자 권한으로 할 수 있으면 need-admin을 던진다. 비밀번호를 묻기 전에 알 수 있는
   * 거절은 먼저 한다. 쓸 수 없는 계정이면 처음의 까닭을 그대로
   */
  function needAdmin(server: Server, folder: string, denied: unknown): Promise<never> {
    return use(server, async (session, connection) => {
      const real = await realFolder(session, folder)
      const route = await adminRoute(admin!, server, session, connection, real, true).catch((error: unknown) => {
        throw error instanceof FileError && error.kind !== 'permission' ? error : denied
      })
      const unsafe = route.uid === undefined ? undefined : await seenUnsafe(session, real, route.uid)
      if (unsafe !== undefined) throw new UploadError('admin-folder', undefined, { said: unsafeReason(real, unsafe) })
      throw new FileError('need-admin')
    })
  }

  /** root의 눈으로 올릴 폴더를 찾고 본다. 남이 바꿀 수 있으면 던진다 */
  function probeAsRoot(server: Server, folder: string): Promise<{ real: string; fold: boolean }> {
    return use(server, async (session, connection) => {
      const { uid } = await admin!.probe(server, connection)
      if (uid === undefined) throw new FileError('no-admin')
      const home = String(await session.realpath('.'))
      const found = await admin!.use(server, connection, async (root) => {
        // 고른 경로 그대로 넘긴다. 푼 경로를 넘기면 가는 길의 링크를 남이 바꿀 수 있는지 보지 못한다
        const real = await rootFolder(adminHands(root, uid, home), folder)
        return { real, fold: await tryCreate(server, root.session, real, { ...boundTo(server), admin: true }) }
      })
      // 만들기·저장과 같은 시간 동안은 이 폴더를 다시 묻지 않는다
      admin!.confirm(server.id, `dir:${folder}`)
      return found
    })
  }

  const prepare =
    (folder: string, paths: string[]): Prepare =>
    async (server, signal, asAdmin = false) => {
      try {
        const scanned = await scanLocal(paths, limits, signal)
        if (asAdmin && !admin) throw new FileError('permission')
        const { real, fold } = asAdmin
          ? await probeAsRoot(server, folder)
          : await probe(server, folder).catch((error: unknown) => {
              if (!admin || !(error instanceof UploadError && error.kind === 'permission')) throw error
              return needAdmin(server, folder, error)
            })
        const there = serverPlace(asAdmin ? asRoot(server) : asUser(server), fold)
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
            value: { files, bytes, same, skipped: scanned.skipped, ...(asAdmin && { admin: true as const }) },
            checkName: (key, name) => checkRename(planned, key, name, there).catch(() => '서버의 폴더를 읽지 못했어요'),
            resolve(answers) {
              const resolved = resolveAnswers(planned, answers, there)
              if (!resolved.ok) return resolved
              growth = resolved.items.flatMap((item) => item.files).reduce((sum, file) => sum + (file.mode === 'overwrite' ? Math.max(0, file.source.size - (file.replaces?.size ?? 0)) : 0), 0)
              return { ok: true, works: resolved.items.map((item) => work(bound, real, folder, item, asAdmin)) }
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
        if (error instanceof SudoError) return error.kind === 'need-password' || error.kind === 'wrong' ? fail('need-admin', '관리자 권한이 필요해요') : fail('permission', '관리자 권한으로 열지 못했어요')
        if (error instanceof FileError && error.kind === 'need-admin') return fail('need-admin', '관리자 권한이 필요해요')
        if (error instanceof UploadError) {
          if (error.kind === 'admin-folder') return fail('permission', reasonOf(error))
          if (error.kind === 'permission') return fail('permission', '이 폴더에 쓸 권한이 없어요')
          if (error.kind === 'folder-gone') return fail('not-found', reasons(computerName(platform().os))['folder-gone'])
          if (error.kind === 'disk-full') return fail('no-space', reasons(computerName(platform().os))['disk-full'])
          if (error.kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
        }
        const kind = error instanceof FileError ? error.kind : 'failed'
        // 화면은 이 code에 [여는 방법]을 단추로 단다
        if (kind === 'mac-protected') return fail('mac-protected', '맥이 이 폴더를 보호하고 있어요')
        if (kind === 'permission') return fail('permission', '서버의 폴더를 읽을 권한이 없어요')
        if (kind === 'disconnected') return fail('disconnected', '연결이 끊겼어요')
        return fail('failed', '서버의 폴더를 읽지 못했어요')
      }
    }

  return prepare
}

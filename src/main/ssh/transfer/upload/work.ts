// 업로드 줄 하나의 일: 폴더를 만들고, 파일마다 임시 파일로 올려 이름을 주거나 덮어쓴다
import { randomBytes } from 'node:crypto'
import type { Server } from '../../../../shared/models/server'
import type { VerifiedConnection } from '../../connection/client'
import type { Session } from '../../files/session'
import { changedSince, type Stamp } from '../../../../shared/rules/changed'
import { joinPath } from '../../../../shared/rules/path'
import { revealed } from '../../../../shared/rules/text'
import { transferFolderNameMaxChars } from '../../../config/transfer'
import { localAttrs, type SourceFile } from '../../../localFiles/source'
import { platform } from '../../../system/platform'
import type { Bound } from '../../files/bound'
import { attrsOf } from '../../files/list'
import { isTempPath, removeTemp } from '../../files/save'
import { S_IFDIR, S_IFREG, type ScanLimits } from '../download/scan'
import { limited } from '../limit'
import { whereOf, type Item } from '../names'
import { gigabytes, Warned, type FileContext, type Later, type Queue, type Work } from '../queue'
import type { Partial as Kept } from '../resume/ledger'
import { remoteHash } from '../resume/remoteHash'
import { AskError, Interrupted, paused } from '../resume/signals'
import { looksSent, sameStamp } from '../resume/verify'
import { uploadError, UploadError, uploadFile } from './file'
import { BUSY, type createReplacer, type OwnFolder } from './overwrite'
import { openFolders, protectedTargets, rootFolder } from './rooted'
import type { Hands } from '../hands'
import { failedMany, reasonOf } from './reasons'
import type { Recheck } from './recheck'
import { baseName, byDepth, makeFolder, parentOf, place, stampAt, tempName, type freeOn } from './remote'
import type { LocalNode } from './scan'
import type { Temps } from './temps'
import type { UploadPlan } from './plan'

export interface WorkDeps {
  useOpen: Queue['useOpen']
  limits: ScanLimits
  chunk: number
  uploadParallel: number
  resumeMin: number
  serverFree: typeof freeOn
  replacer: ReturnType<typeof createReplacer>
  temps: Temps
  recheck: Recheck
  /** 사용자가 만든 것을 치운다 */
  tidy(server: Server, session: Session, connection: VerifiedConnection): Promise<void>
}

export function createUploadWork({ useOpen, limits, chunk, uploadParallel, resumeMin, serverFree, replacer, temps, recheck, tidy }: WorkDeps) {
  const { resumable, again, halfWritten, localHash } = recheck
  const { remember, privateFolder } = temps

  /** 폴더를 만들 권한이 없다. 어느 폴더인지 말한다 */
  function noWrite(parent: string): UploadError {
    const name = baseName(parent) || '/'
    const short = name.length > transferFolderNameMaxChars ? `${name.slice(0, transferFolderNameMaxChars - 1)}…` : name
    return new UploadError('permission', undefined, { said: `${revealed(short)} 폴더에 쓸 권한이 없어요`, place: revealed(parent) })
  }

  function work(bound: Bound, root: string, folder: string, item: Item<LocalNode>, elevated: boolean, restored?: (string | null)[]): Work {
    let asRoot = elevated
    const windows = platform().os === 'windows'
    const plan: UploadPlan = { direction: 'upload', root, folder, item, bound }
    restored?.forEach((path, n) => {
      if (path !== null && item.folders[n]) item.folders[n].path = path
    })
    /** 폴더를 한 번 만들어 봤다. 다시 만들 때는 안의 것이 있을 수 있다 */
    let tried = restored !== undefined
    /** 처음 덮어쓸 때 한 번. 사용자의 것과 root의 것은 따로다(남의 폴더에는 들어가지 않는다) */
    const holding = new Map<boolean, Promise<string>>()
    /** 이 줄의 임시 파일을 둔 나만 들어가는 폴더와 root의 것인지. 끝나면 치운다 */
    const mine = new Map<string, boolean>()
    /** 관리자 줄이 덮지 않는 파일의 번호 */
    let denied = new Set<number>()
    /** 서버에 남긴 것을 적을 때. root가 만든 것은 root가 치운다 */
    const made = (rooted: boolean): Bound => (rooted ? { ...bound, admin: true } : bound)
    const own: OwnFolder = {}
    let owner: Server | undefined
    /** 이 줄이 쓰는 폴더 */
    const hold = (server: Server, path: string, rooted: boolean): void => {
      owner = server
      mine.set(path, rooted)
      temps.use(server.id, path, made(rooted))
    }
    /** 줄의 일이 끝났다. 이 줄의 폴더를 치운다. 끊긴 것은 저절로 다시 붙지 않는다. 다음 연결에서 지운다 */
    async function clear(connected: boolean): Promise<void> {
      const making = [...holding]
      holding.clear()
      for (const [rooted, one] of making) {
        const path = await one.catch(() => undefined)
        if (path) mine.set(path, rooted)
      }
      const server = owner
      if (!server || !mine.size) return
      // 비어 있지 않으면(남긴 새 파일) 지워지지 않는다
      for (const [one, rooted] of mine) temps.done(server.id, one, made(rooted))
      // root의 것은 여기서 지우지 않는다. 줄이 통로를 놓기 전에 지운다
      if (connected) await useOpen(server, (session, connection) => tidy(server, session, connection)).catch(() => {})
    }

    /**
     * 관리자 줄이 만들기 전에: 올릴 폴더와 합칠(이미 있는) 폴더를 남이 바꿀 수 없는지 모두 본다. 하나라도 걸리면
     * 아무것도 만들지 않는다. 덮지 않는 파일도 여기서 가려 둔다
     */
    async function checkAsRoot(hands: Hands, signal: AbortSignal): Promise<void> {
      // 고른 경로로 다시 푼다. 가는 길의 링크도 다시 보고, 푼 자리가 처음과 다르면 멈춘다
      if ((await rootFolder(hands, folder, signal)) !== root) throw new UploadError('folder-gone')
      /** 있을 수 있는 폴더의 자리. 새로 만드는 폴더 아래는 아직 없다 */
      const there = new Map<Item<LocalNode>['folders'][number], string>()
      /** 그 가운데 이미 있는 것. 남이 바꿀 수 있는지 한 번에 본다 */
      const merged: { path: string; name: string }[] = []
      for (const level of byDepth(item.folders)) {
        for (const one of level) {
          const parent = one.parent ? there.get(one.parent) : root
          const path = one.path ?? (parent !== undefined && (one.mode === 'merge' || (tried && one.parent)) ? joinPath(parent, one.name) : undefined)
          if (path === undefined || (await stampAt(hands.session, path))?.type !== S_IFDIR) continue
          merged.push({ path, name: one.name })
          there.set(one, path)
        }
      }
      const [open] = await openFolders(hands, merged.map(({ path }) => path), signal)
      if (open !== undefined) throw new UploadError('admin-folder', merged[open]!.name)
      const targets = item.files.flatMap((file, index) => {
        const folderPath = file.folder ? there.get(file.folder) : root
        return file.mode === 'overwrite' && folderPath !== undefined ? [{ index, path: joinPath(folderPath, file.name) }] : []
      })
      denied = await protectedTargets(hands, targets, signal)
    }

    /** 다 올린 임시 파일로 덮는다 */
    function cover(context: FileContext, partial: Kept, target: string, expected: Stamp | undefined, began: boolean): Later {
      const { server, signal, finishing, interrupted } = context
      const sending = (): void => context.keep({ ...partial, replacing: true })
      const later = replacer.add({ server, bound, hands: context.hands, temp: partial.temp, target, expected, size: partial.size, signal, finishing, own, sending, resumed: interrupted, ...(began && { began: true as const }) })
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
      ...(asRoot && { admin: true as const }),
      elevate: () => void (asRoot = true),
      denied: (error) => error instanceof UploadError && (error.kind === 'permission' || error.kind === 'not-writable'),
      folderPaths: () => item.folders.map((made) => made.path ?? null),
      ended: clear,
      where: (index) => whereOf(item, index),
      slots: { per: 'server', count: uploadParallel, chunk },
      async ready({ session }, remaining) {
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
        const parent = parentOf(partial.temp)
        const rooted = mine.get(parent) ?? asRoot
        remember(server.id, partial.temp, made(rooted))
        if (isTempPath(parent)) temps.spend(server.id, parent, made(rooted))
        void useOpen(server, (session, connection) => tidy(server, session, connection)).catch(() => {})
      },
      async folders(hands, signal, named) {
        const { session } = hands
        // 아무것도 만들기 전에 모두 본다. 이어 할 때마다 다시
        if (hands.root) await checkAsRoot(hands, signal)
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
                const mode = (windows ? 0o777 : (folder.source.mode & 0o777) | 0o700) & (hands.root ? 0o755 : 0o777)
                const parent = folder.parent?.path ?? root
                // 지난번에 만든 이름이 있으면 그 폴더에. 안의 것은 만들고 답을 못 받았을 수 있다
                const again = folder.path !== undefined
                folder.path = await makeFolder(session, parent, again ? baseName(folder.path!) : folder.name, again || (redo && folder.parent) ? 'merge' : folder.mode, mode).catch((error: unknown) => {
                  failed = true
                  throw error instanceof UploadError && error.kind === 'permission' ? noWrite(parent) : error
                })
                if (!folder.parent) named(baseName(folder.path))
              })
            )
          )
          if (signal.aborted) return
        }
      },
      async file(index, context) {
        const { server, session, signal, progress, named, slots, interrupted, again: retaken, accepted } = context
        const job = item.files[index]!
        const folder = job.folder?.path ?? root
        const target = joinPath(folder, job.name)
        const expected = accepted?.target ?? job.replaces
        /** 지금 적어 둔 것. 옮기는 동안 watermark를 고친다 */
        let partial: Kept | undefined = context.partial && { ...context.partial }
        const set = (next: Kept | undefined): void => context.keep((partial = next))
        /** 덜 올렸거나 지울 임시 파일 */
        let temp: string | undefined
        /** 만들기 앞서 적어 둔 새 임시 파일의 이름을 뺀다 */
        let created: (() => void) | undefined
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
          const [theirs, mine] = await Promise.all([remoteHash({ hands: context.hands, signal }, path, ours.size), localHash(job.source, ours.size, signal).catch(() => undefined)])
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
            hold(server, inside, context.hands.root !== undefined)
            if (!(await replacer.settled(server, context.hands, inside, signal))) {
              if (signal.aborted) return
              throw new Interrupted(true, BUSY)
            }
            const left = await stampAt(session, partial.temp)
            const began = `${partial.temp}.began`
            if (left?.type === S_IFREG && (await stampAt(session, began)) && left.size === partial.size) {
              // 그 사이 덮지 않는 파일이 됐으면 손대지 않는다. 새 파일은 남긴다
              if (context.hands.root && denied.has(index)) throw new Warned(`덮어쓰지 않았어요. 새 파일은 서버의 ${partial.temp}에 온전히 있어요`)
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
                const [theirs, ours] = await Promise.all([remoteHash({ hands: context.hands, signal }, target, partial.size), localHash(job.source, partial.size, signal)])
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
          // 이름을 주고 적기 전에 끊겼다. 작은 파일은 만들기 앞서 적은 것에 도중의 값도 없어서, 이 PC의 것으로 견준다
          const known = partial ?? (interrupted && retaken ? await localAttrs(job.source.path, job.source.follow === true).catch(() => undefined) : undefined)
          if (known && !(partial?.temp && (await stampAt(session, partial.temp)))) {
            const name = await arrived(known)
            if (name) {
              progress(known.size)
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
            if (context.hands.root && denied.has(index)) throw new UploadError('protected')
          }
          if (partial) {
            temp = partial.temp || undefined
            // 덮어쓰기의 임시 파일인지는 놓인 곳이 말한다
            const guarded = isTempPath(parentOf(partial.temp))
            if (guarded) hold(server, parentOf(partial.temp), context.hands.root !== undefined)
            kept = await again(context, job.source, partial, guarded)
            if (kept) {
              // 앞부분이 같으니 지금 파일 전체를 올린다
              const { size, modifiedAt } = kept.local
              set({ ...partial, size, modifiedAt })
              context.grow(size - job.source.size)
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
          const rooted = context.hands.root !== undefined
          /** root가 새로 만드는 것에는 남의 쓰기를 주지 않는다 */
          const allowed = rooted ? 0o755 : 0o777
          if (!kept) {
            if (overwrite) {
              let folderOfTemps = holding.get(rooted)
              if (!folderOfTemps) holding.set(rooted, (folderOfTemps = privateFolder(session, server, made(rooted), root)))
              temp = joinPath(await folderOfTemps, `infradesk-${randomBytes(12).toString('hex')}`)
            } else temp = tempName(folder)
          }
          // 덮어쓰기의 것은 적어 둔 폴더 안이라 다음에 찾는다
          if (!kept && !overwrite) created = await temps.making(server.id, temp!, made(rooted))
          // 덮어쓸 것이 없어져 새 파일이 됐다. 0600인 임시 파일을 새로 올릴 때처럼. 여기서는 umask가 안 걸려서 남의 쓰기는 뺀다
          const restore = job.mode === 'overwrite' && !overwrite ? (windows ? 0o644 : (job.source.mode & 0o755) | 0o600) : partial?.mode
          const resume = kept && partial ? { ...kept, from: partial.mark, ...(restore !== undefined && { mode: restore & allowed }) } : undefined
          kept = undefined
          const size = await uploadFile({
            session,
            source: job.source,
            temp: temp!,
            mode: overwrite ? 0o600 : (windows ? 0o666 : (job.source.mode & 0o777) | 0o600) & allowed,
            private: overwrite,
            signal,
            chunk,
            slots,
            workers: uploadParallel,
            ...(resume && { resume }),
            ...(!overwrite && { guardFrom: resumeMin }),
            created: (made) => {
              // 훑은 뒤에 크기가 바뀌었으면 막대도 지금 것으로
              context.grow(made.size - job.source.size)
              set({ temp: made.resumable ? temp! : '', mark: 0, size: made.size, modifiedAt: made.modifiedAt, ...(made.uid !== undefined && { uid: made.uid }), ...(made.mode !== undefined && { mode: made.mode }) })
            },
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
          // 덮지 않기로 한 것. 까닭을 그대로 알린다
          if (error instanceof Warned) throw error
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
          if (temp && !(await removeTemp(session, temp))) remember(server.id, temp, made(context.hands.root !== undefined))
          created?.()
        }
      },
      reason: reasonOf,
      place: (error) => (error instanceof UploadError ? error.place : undefined),
      failedMany
    }
  }

  return work
}

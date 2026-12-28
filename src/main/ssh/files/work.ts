// 파일 작업: 새로 만들기, 이름 바꾸기, 삭제, 복사. 모두 로그인한 사용자의 권한으로 한다.
// 화면이 준 종류는 믿지 않고 그때그때 lstat으로 본다. 삭제는 세어 본 번호로만, 한 번만 한다
import { randomBytes } from 'node:crypto'
import type { ClientChannel } from 'ssh2'
import type { ItemKind, PasteInfo, PasteLook, PasteMode, RemoveCount, Removed, RemoveItem, RemoveLook, Renamed } from '../../../shared/models/files'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { checkFileName, freeName, sameNameKey } from '../../../shared/rules/fileName'
import { joinPath } from '../../../shared/rules/path'
import { fail } from '../../../shared/rules/serverRules'
import { removeCountMax } from '../../../shared/config/limits'
import { copyScript, countScript, discardScript, OP_EXIT, removeScript, sumsScript, type OpMarks } from '../../commands/files/common/ops'
import { overwriteScript, SAVE_EXIT } from '../../commands/files/common/save'
import { openStdinScript, runScript, type Script, type Target } from '../../commands/run'
import { copyTreeMaxMs, removeCountMs, removeMaxMs, sftpOpenTimeoutMs } from '../../config/serverFiles'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import { attrsOf, FileError, listFolder, loginFolder, whole, type ListLimits } from './list'
import { SFTP_STATUS, SftpError, type Session } from './session'

export interface FileWorkOptions {
  /** 서버의 파일 연결에서 work를 돌린다. 도는 동안에는 쉬는 것으로 세지 않는다 */
  use<T>(server: Server, work: (session: Session, connection: VerifiedConnection) => Promise<T>): Promise<T>
  server(serverId: string): Server | undefined
  log: Recorder
  limits?: ListLimits
  /** path나 그 안의 파일을 저장하거나 읽는 중이다 */
  busy(serverId: string, path: string): boolean
  /** 이름이 바뀌었다. 읽어 둔 것을 새 경로로 옮긴다 */
  moved(serverId: string, renamed: Renamed): void
  /** 시험에서 작은 값을 쓴다 */
  countMs?: number
  removeMs?: number
  copyMs?: number
}

type WorkFailure = 'invalid-name' | 'exists' | 'permission' | 'not-found' | 'busy' | 'protected' | 'changed' | 'stale' | 'no-command' | 'disconnected' | 'cancelled' | 'folder-over' | 'same-file' | 'unknown' | 'broken' | 'failed'

class WorkError extends Error {
  readonly kind: WorkFailure
  constructor(kind: WorkFailure, message: string) {
    super(message)
    this.kind = kind
  }
}

const gone = (): WorkError => new WorkError('not-found', '없어졌어요')
const exists = (): WorkError => new WorkError('exists', '같은 이름이 있어요')
const busyNow = (): WorkError => new WorkError('busy', '저장하는 중이에요')
const noCommand = (): WorkError => new WorkError('no-command', '이 서버에서는 할 수 없어요')
/** 앱에서 지우지 않는 곳 */
const protect = (why: string): WorkError => new WorkError('protected', `이 폴더는 앱에서 지우지 않아요. ${why}`)
const WHY = {
  top: '서버가 쓰는 폴더예요',
  home: '로그인 폴더나 그 위의 폴더예요',
  mounted: '안에 다른 디스크가 연결돼 있어요'
} as const

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`)
const statusOf = (error: unknown): number | undefined => (error instanceof SftpError ? error.status : undefined)
const tempName = (): string => `.infradesk-${randomBytes(12).toString('hex')}`
const newMarks = (): OpMarks => ({ start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` })

interface Seen extends PasteInfo {
  uid: number
}

function seenOf(raw: unknown): Seen {
  const attrs = attrsOf(raw)
  const mode = whole(attrs['mode'], 0xffff)
  const type = mode & 0o170000
  const kind: ItemKind = type === 0o040000 ? 'dir' : type === 0o100000 ? 'file' : type === 0o120000 ? 'link' : 'other'
  return { kind, size: whole(attrs['size'], Number.MAX_SAFE_INTEGER), modifiedAt: whole(attrs['mtime'], 0xffffffff) * 1000, uid: whole(attrs['uid'], 0xffffffff) }
}

/** 링크는 따라가지 않는다. 없으면 undefined */
async function lstat(session: Session, path: string): Promise<Seen | undefined> {
  try {
    return seenOf(await session.lstat(path))
  } catch (error) {
    if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
    throw error
  }
}

async function need(session: Session, path: string): Promise<Seen> {
  const seen = await lstat(session, path)
  if (!seen) throw gone()
  return seen
}

/** 링크를 거친 폴더의 진짜 자리에 있는 path */
const realOf = async (session: Session, path: string): Promise<string> => {
  const parent = await session.realpath(parentOf(path))
  return typeof parent === 'string' ? joinPath(parent, baseName(path)) : path
}

/** 폴더에 있는 이름들(눈에 같은 것끼리 같게) */
async function namesIn(session: Session, folder: string, limits?: ListLimits): Promise<{ names: string[]; keys: Set<string>; truncated: boolean }> {
  const list = await listFolder(session, folder, limits)
  const names = list.entries.map((entry) => entry.name)
  return { names, keys: new Set(names.map(sameNameKey)), truncated: list.truncated }
}

/** 겹치는 것을 버리고, 다른 것의 안에 있는 것은 바깥 것만 */
const outermost = (paths: string[]): string[] => {
  const all = [...new Set(paths)]
  return all.filter((path) => !all.some((other) => other !== path && inside(path, other)))
}

export function createFileWork({ use, server: serverOf, log, limits, busy, moved, countMs = removeCountMs, removeMs = removeMaxMs, copyMs = copyTreeMaxMs }: FileWorkOptions) {
  /** 서버마다 지우려고 물어 둔 것 하나 */
  const asked = new Map<string, { ticket: number; server: Server; items: RemoveItem[]; cancel: AbortController }>()
  /** 서버마다 도는 복사의 멈춤 */
  const copying = new Map<string, Set<() => void>>()
  let tickets = 0

  const targetOf = (server: Server, connection: VerifiedConnection): Target => ({ connection, server: { id: server.id, name: server.name }, log })

  async function run<T>(serverId: string, work: (session: Session, connection: VerifiedConnection, server: Server) => Promise<T>): Promise<Result<T>> {
    const server = serverOf(serverId)
    if (!server) return fail('failed', '서버를 찾을 수 없어요')
    let session: Session | undefined
    try {
      return { ok: true, value: await use(server, (opened, connection) => work((session = opened), connection, server)) }
    } catch (error) {
      if (error instanceof WorkError) return fail(error.kind, error.message)
      if (statusOf(error) === SFTP_STATUS.permissionDenied || (error instanceof FileError && error.kind === 'permission')) return fail('permission', '권한이 없어요')
      if (session?.dead || (error instanceof FileError && error.kind === 'disconnected')) return fail('disconnected', '연결이 끊겼어요')
      if (statusOf(error) === SFTP_STATUS.noSuchFile || (error instanceof FileError && error.kind === 'not-found')) return fail('not-found', '없어졌어요')
      return fail('failed', '하지 못했어요')
    }
  }

  /** 글 하나를 돌리고 start를 본 출력을 돌려준다. 돌지 않았으면 no-command, 끝을 모르면 exit가 null */
  async function said(target: Target, script: Script, marks: OpMarks, timeoutMs: number, signal = new AbortController().signal): Promise<{ exit: number | null; out: string; done: boolean }> {
    const ran = await runScript(target, script, { signal, timeoutMs })
    if (!ran.ok) {
      if (ran.code === 'refused') throw noCommand()
      return { exit: null, out: '', done: false }
    }
    if (ran.exit !== null && !ran.stdout.includes(`${marks.start}\n`)) throw noCommand()
    return { exit: ran.exit, out: ran.stdout, done: ran.exit === 0 && ran.stdout.includes(`${marks.done}\n`) }
  }

  // ── 새로 만들기 ──

  const create = (serverId: string, folder: string, typed: string, kind: 'file' | 'dir'): Promise<Result<string>> =>
    run(serverId, async (session) => {
      const checked = checkFileName(typed)
      if (!checked.ok) throw new WorkError('invalid-name', checked.message)
      // 바이트는 달라도 눈에 같은 이름이 있으면 만들지 않는다. 목록을 못 읽는 폴더는 서버의 답에 맡긴다
      const there = await namesIn(session, folder, limits).catch(() => undefined)
      if (there?.keys.has(sameNameKey(checked.name))) throw exists()
      const path = joinPath(folder, checked.name)
      try {
        if (kind === 'dir') await session.mkdir(path)
        else {
          const handle = await session.createNew(path)
          if (Buffer.isBuffer(handle)) await session.closeHandle(handle)
        }
      } catch (error) {
        if (statusOf(error) === SFTP_STATUS.failure && (await lstat(session, path))) throw exists()
        throw error
      }
      return path
    })

  // ── 이름 바꾸기 ──

  const rename = (serverId: string, path: string, typed: string): Promise<Result<Renamed>> =>
    run(serverId, async (session) => {
      const folder = parentOf(path)
      const old = baseName(path)
      const same = { from: path, to: path, realFrom: path, realTo: path }
      if (typed === old) return same
      const checked = checkFileName(typed)
      if (!checked.ok) throw new WorkError('invalid-name', checked.message)
      const name = checked.name
      if (name === old) return same
      if (busy(serverId, path)) throw busyNow()
      const source = await need(session, path)
      const to = joinPath(folder, name)
      const there = await namesIn(session, folder, limits).catch(() => undefined)
      if (there?.names.some((other) => other !== old && sameNameKey(other) === sameNameKey(name))) throw exists()
      const realFrom = await realOf(session, path)
      const renamed: Renamed = { from: path, to, realFrom, realTo: joinPath(parentOf(realFrom), name) }
      try {
        await session.rename(path, to)
      } catch (error) {
        if (statusOf(error) !== SFTP_STATUS.failure) throw error
        const taken = await lstat(session, to)
        if (!taken) throw error
        // 맥처럼 대소문자나 NFC/NFD를 같게 보는 곳에서는 새 이름이 자기 자신이다. 따로 있는 것이 없을 때만 덮어쓰는 이름 바꾸기를 쓴다
        const itself =
          sameNameKey(name).toLowerCase() === sameNameKey(old).toLowerCase() &&
          there !== undefined &&
          !there.truncated &&
          !there.names.includes(name) &&
          taken.kind === source.kind &&
          taken.size === source.size &&
          taken.modifiedAt === source.modifiedAt &&
          taken.uid === source.uid
        if (!itself) throw exists()
        await session.posixRename(path, to)
      }
      moved(serverId, renamed)
      return renamed
    })

  // ── 삭제 ──

  /** 앱에서 지우지 않는 곳. 마지막 링크는 따라가지 않는다(링크는 링크만 지운다) */
  async function guard(session: Session, path: string, kind: ItemKind): Promise<void> {
    const real = await realOf(session, path)
    for (const at of [path, real]) if (at === '/' || parentOf(at) === '/') throw protect(WHY.top)
    if (kind !== 'dir') return
    const home = await loginFolder(session)
    const realHome = await session.realpath(home)
    for (const at of [home, typeof realHome === 'string' ? realHome : home]) if (inside(at, real)) throw protect(WHY.home)
  }

  const removeLook = (serverId: string, paths: string[]): Promise<Result<RemoveLook>> =>
    run(serverId, async (session, _connection, server) => {
      const items: RemoveItem[] = []
      for (const path of outermost(paths)) {
        const seen = await lstat(session, path)
        if (!seen) continue
        await guard(session, path, seen.kind)
        items.push({ path, kind: seen.kind })
      }
      if (!items.length) throw gone()
      removeDrop(serverId)
      const ticket = ++tickets
      asked.set(serverId, { ticket, server, items, cancel: new AbortController() })
      return { ticket, items }
    })

  /** 창을 닫았다. 세는 것도 그만둔다 */
  function removeDrop(serverId: string): void {
    asked.get(serverId)?.cancel.abort()
    asked.delete(serverId)
  }

  const removeCount = (serverId: string, ticket: number): Promise<Result<RemoveCount>> =>
    run(serverId, async (session, connection, server) => {
      const mine = asked.get(serverId)
      if (mine?.ticket !== ticket) throw new WorkError('stale', '다시 골라 주세요')
      const total: RemoveCount = { files: 0, bytes: 0 }
      for (const { path, kind } of mine.items) {
        if (mine.cancel.signal.aborted) throw new WorkError('cancelled', '그만뒀어요')
        if (kind !== 'dir') {
          total.files++
          total.bytes += (await lstat(session, path))?.size ?? 0
          continue
        }
        const marks = newMarks()
        const counted = await said(targetOf(server, connection), countScript(path, removeCountMax, marks), marks, countMs, mine.cancel.signal).catch(() => undefined)
        const files = /^files +(\d+)$/m.exec(counted?.out ?? '')?.[1]
        const kb = /^kb (\d+)$/m.exec(counted?.out ?? '')?.[1]
        if (!counted?.done || files === undefined) total.unknown = true
        total.files += Number(files ?? 0)
        total.bytes += Number(kb ?? 0) * 1024
      }
      if (total.files > removeCountMax) total.over = true
      return total
    })

  async function removeOne(session: Session, target: Target, { path, kind }: RemoveItem): Promise<void> {
    const now = await need(session, path)
    if (now.kind !== kind) throw new WorkError('changed', '그사이 다른 것으로 바뀌었어요')
    await guard(session, path, kind)
    if (kind !== 'dir') return session.unlink(path)
    // 빈 폴더는 이것으로 끝난다. 연결된 디스크의 자리(빈 폴더)는 서버가 거절한다
    try {
      return await session.rmdir(path)
    } catch (error) {
      if (statusOf(error) !== SFTP_STATUS.failure) throw error
    }
    const marks = newMarks()
    const ran = await said(target, removeScript(parentOf(path), baseName(path), marks), marks, removeMs)
    if (ran.done) return
    if (ran.exit === OP_EXIT.protected) throw protect(WHY.home)
    if (ran.exit === OP_EXIT.mounted) throw protect(WHY.mounted)
    if (ran.exit === OP_EXIT.changed) throw new WorkError('changed', '그사이 다른 것으로 바뀌었어요')
    if (ran.exit === OP_EXIT.noFolder) throw new WorkError('permission', '권한이 없어요')
    if (ran.exit === OP_EXIT.partial) throw new WorkError('permission', '권한이 없어서 일부만 지웠어요')
    throw new WorkError('unknown', '삭제가 끝났는지 확인하지 못했어요')
  }

  const remove = (serverId: string, ticket: number): Promise<Result<Removed>> =>
    run(serverId, async (session, connection, server) => {
      const mine = asked.get(serverId)
      // 번호는 한 번만 듣는다
      if (mine?.ticket !== ticket) throw new WorkError('stale', '다시 골라 주세요')
      removeDrop(serverId)
      if (mine.server.host !== server.host || mine.server.port !== server.port || mine.server.user !== server.user) throw new WorkError('stale', '서버 정보가 바뀌었어요')
      if (mine.items.some(({ path }) => busy(serverId, path))) throw busyNow()
      const result: Removed = { removed: [], failed: [] }
      for (const item of mine.items) {
        try {
          await removeOne(session, targetOf(server, connection), item)
          result.removed.push(item.path)
        } catch (error) {
          // 끊겼거나 끝을 모르면 더 하지 않는다
          if (session.dead || (error instanceof WorkError && error.kind === 'unknown')) throw new WorkError('unknown', '삭제가 끝났는지 확인하지 못했어요')
          const message = error instanceof WorkError ? error.message : statusOf(error) === SFTP_STATUS.permissionDenied ? '권한이 없어요' : '지우지 못했어요'
          result.failed.push({ path: item.path, message })
        }
      }
      return result
    })

  // ── 복사 ──

  const pasteLook = (serverId: string, sources: string[], folder: string): Promise<Result<PasteLook[]>> =>
    run(serverId, async (session) => {
      const into = await session.realpath(folder)
      const found: PasteLook[] = []
      for (const source of outermost(sources)) {
        const { uid: _uid, ...from } = await need(session, source)
        const realSource = await realOf(session, source)
        if (from.kind === 'dir' && typeof into === 'string' && inside(into, realSource)) throw new WorkError('same-file', '폴더를 자기 안에는 붙여넣을 수 없어요')
        const name = baseName(source)
        const dest = await lstat(session, joinPath(folder, name))
        const same = typeof into === 'string' && joinPath(into, name) === realSource
        found.push({ source, name, from, same, ...(dest && { to: { kind: dest.kind, size: dest.size, modifiedAt: dest.modifiedAt } }) })
      }
      return found
    })

  /** from을 새 임시 폴더 temp 안의 item으로 베낀다. 그만두면 서버의 cp를 멈추고 임시 폴더를 지운다 */
  async function copy(serverId: string, target: Target, from: string, temp: string, item: string): Promise<void> {
    const marks = newMarks()
    const channel: ClientChannel | undefined = await openStdinScript(target, copyScript(from, temp, item, marks), sftpOpenTimeoutMs)
    if (!channel) throw noCommand()
    let stopped = false
    let cut: NodeJS.Timeout | undefined
    const stop = (): void => {
      if (stopped) return
      stopped = true
      // 입력을 닫으면 서버가 치우고 끝낸다. 답이 없으면 채널을 닫는다
      channel.end()
      cut = setTimeout(() => channel.close(), sftpOpenTimeoutMs)
    }
    const running = copying.get(serverId) ?? new Set()
    copying.set(serverId, running.add(stop))
    const timer = setTimeout(stop, copyMs)
    let out = ''
    // SFTP만 주는 계정은 무엇을 보내도 입력을 기다리며 아무 말이 없다
    const silent = setTimeout(() => !out.includes(marks.start) && channel.close(), sftpOpenTimeoutMs)
    const exit = await new Promise<number | null>((resolve) => {
      let code: number | null = null
      channel
        .on('data', (data: Buffer) => (out = `${out}${data.toString('utf8')}`.slice(-4096)))
        .on('exit', (given: number | null) => (code = given))
        .on('error', () => {})
        .on('close', (given?: number | null) => resolve(given ?? code))
      channel.stderr.on('data', () => {}).on('error', () => {})
    })
    clearTimeout(timer)
    clearTimeout(silent)
    clearTimeout(cut)
    running.delete(stop)
    if (!running.size) copying.delete(serverId)
    if (exit === 0 && out.includes(`${marks.done}\n`)) return
    if (stopped) throw new WorkError('cancelled', '복사를 멈췄어요')
    if (!out.includes(`${marks.start}\n`)) throw noCommand()
    if (exit === null) throw new WorkError('disconnected', '연결이 끊겨서 복사하지 못했어요')
    if (exit === OP_EXIT.noSource) throw gone()
    throw new WorkError('failed', '복사하지 못했어요. 권한이 없거나 디스크가 꽉 찼을 수 있어요')
  }

  const discard = async (target: Target, path: string): Promise<void> => {
    const marks = newMarks()
    await said(target, discardScript(path, marks), marks, removeMs).catch(() => {})
  }

  /** 파일 위에 파일. 저장과 같은 글로 덮어써서 있던 파일의 inode, 소유자, 권한이 남는다 */
  async function overwrite(serverId: string, session: Session, target: Target, source: string, dest: string): Promise<void> {
    if (busy(serverId, dest)) throw busyNow()
    // 임시 파일과 사본은 붙일 폴더 안의 나만 들어가는 폴더에. /tmp는 큰 파일이면 작을 수 있다
    const temp = joinPath(parentOf(dest), tempName())
    const [item, spare] = [tempName(), tempName()]
    const [fresh, backup] = [joinPath(temp, item), joinPath(temp, spare)]
    let keep = false
    try {
      await copy(serverId, target, source, temp, item)
      const marks = newMarks()
      const sums = await said(target, sumsScript(source, fresh, dest, marks), marks, removeMs)
      if (sums.exit === OP_EXIT.sameFile) throw new WorkError('same-file', '같은 파일이라 덮어쓰지 않았어요')
      const next = /^new (\d+ \d+)$/m.exec(sums.out)?.[1]
      const expected = /^old (\d+ \d+)$/m.exec(sums.out)?.[1]
      if (!sums.done || !next || !expected) throw new WorkError('failed', '덮어쓰지 못했어요. 파일은 그대로예요')
      const handle = await session.createTemp(backup)
      if (Buffer.isBuffer(handle)) await session.closeHandle(handle)
      const script = overwriteScript({ temp: `./${item}`, target: dest, backup: `./${spare}`, within: temp, expected, next }, marks)
      const ran = await runScript(target, script, { signal: new AbortController().signal, timeoutMs: removeMs })
      if (ran.ok && ran.exit === 0 && ran.stdout.includes(`${marks.done} ${next}\n`)) return
      if (ran.ok && ran.exit === SAVE_EXIT.broken) {
        keep = true
        throw new WorkError('broken', `덮어쓰다 실패해서 파일이 일부만 남았어요. 원래 내용은 서버의 ${backup}에, 새 내용은 ${fresh}에 있어요`)
      }
      if (!ran.ok || ran.exit === null) {
        keep = true
        throw new WorkError('unknown', `덮어쓰기가 끝났는지 확인하지 못했어요. 새 내용은 서버의 ${fresh}에 있어요`)
      }
      throw new WorkError('failed', '덮어쓰지 못했어요. 파일은 그대로예요')
    } finally {
      // 우리가 만든 것만 지운다. 끊겼으면 남는다
      if (!keep) {
        for (const path of [fresh, backup]) await session.unlink(path).catch(() => {})
        await session.rmdir(temp).catch(() => {})
      }
    }
  }

  const paste = (serverId: string, source: string, folder: string, mode: PasteMode): Promise<Result<string>> =>
    run(serverId, async (session, connection, server) => {
      const target = targetOf(server, connection)
      const from = await need(session, source)
      const realSource = await realOf(session, source)
      const into = await session.realpath(folder)
      if (from.kind === 'dir' && typeof into === 'string' && inside(into, realSource)) throw new WorkError('same-file', '폴더를 자기 안에는 붙여넣을 수 없어요')
      let name = baseName(source)
      if (mode === 'overwrite') {
        const dest = joinPath(folder, name)
        const to = await need(session, dest)
        if (from.kind !== 'file' || to.kind !== 'file') throw new WorkError('folder-over', '폴더는 덮어쓰지 않아요')
        if (typeof into === 'string' && joinPath(into, name) === realSource) throw new WorkError('same-file', '같은 파일이라 덮어쓰지 않았어요')
        await overwrite(serverId, session, target, source, dest)
        return dest
      }
      const there = await namesIn(session, folder, limits)
      if (mode === 'rename') name = freeName(name, there.keys, from.kind === 'dir')
      else if (there.keys.has(sameNameKey(name))) throw exists()
      const temp = joinPath(folder, tempName())
      const item = tempName()
      await copy(serverId, target, source, temp, item)
      const path = joinPath(folder, name)
      try {
        // 있으면 실패한다. 반쯤 된 것이 제 이름으로 보이는 일이 없다
        await session.rename(joinPath(temp, item), path)
      } catch (error) {
        const taken = statusOf(error) === SFTP_STATUS.failure && (await lstat(session, path))
        await discard(target, temp)
        throw taken ? exists() : error
      }
      await session.rmdir(temp).catch(() => {})
      return path
    })

  return {
    create,
    rename,
    removeLook,
    removeCount,
    removeDrop,
    remove,
    pasteLook,
    paste,
    pasteCancel: (serverId: string): void => {
      for (const stop of copying.get(serverId) ?? []) stop()
    },
    /** 도는 복사의 수. 끄기 전에 묻는다 */
    copies: (): number => [...copying.values()].reduce((sum, running) => sum + running.size, 0)
  }
}

export type FileWork = ReturnType<typeof createFileWork>

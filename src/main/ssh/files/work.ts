// 파일 작업: 새로 만들기, 이름 바꾸기, 삭제, 복사. 로그인한 사용자의 권한으로 하고, 안 되면 사용자가 그러라고 한 때만 관리자 권한으로.
// 화면이 준 종류는 믿지 않고 그때그때 lstat으로 본다. 삭제는 세어 본 번호로만, 한 번만 한다
import { randomBytes } from 'node:crypto'
import type { ItemKind, PasteInfo, PasteLook, PasteMode, RemoveCount, Removed, RemoveItem, RemoveLook, Renamed } from '../../../shared/models/files'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import { checkFileName, freeName, sameNameKey } from '../../../shared/rules/fileName'
import { joinPath } from '../../../shared/rules/path'
import { fail } from '../../../shared/rules/serverRules'
import { removeCountMax } from '../../../shared/config/limits'
import { PROTECTED_KEYS } from '../../config/protectedPaths'
import { limited } from '../transfer/limit'
import { accessScript, batches, copyScript, countScript, discardScript, OP_EXIT, placeScript, readableScript, removeScript, sumsScript, uidScript, type OpMarks } from '../../commands/files/common/ops'
import { isProtected } from '../../commands/files/common/protected'
import { overwriteScript, SAVE_EXIT } from '../../commands/files/common/save'
import { openStdinScript, runScript, type CommandResult, type Script, type Target } from '../../commands/run'
import { copyTreeMaxMs, pasteLookParallel, removeCountMs, removeLookParallel, removeMaxMs, sftpOpenTimeoutMs } from '../../config/serverFiles'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import type { AdminWork } from '../admin/admin'
import { resolveFolder, unsafeReason } from '../admin/resolve'
import { boundTo, sameBound } from './bound'
import { attrsOf, FileError, listFolder, loginFolder, whole, type ListLimits } from './list'
import { renameNew } from './rename'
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
  admin: {
    /** 권한이 없다는 답을 받은 뒤에 관리자 권한으로 할 수 있는지. 안 되면 FileError */
    route(server: Server, session: Session, connection: VerifiedConnection, path: string): Promise<{ uid?: number }>
    /** 관리자 통로에서. 비밀번호가 필요하면 FileError need-admin. reading(읽기만 함)은 그사이 잠그면 그만둔다 */
    run<T>(server: Server, connection: VerifiedConnection, work: (root: AdminWork) => Promise<T>, reading: boolean): Promise<T>
    /** 사용자가 이 폴더의 일을 창에서 확인했다 */
    confirm(serverId: string, folder: string): void
  }
  /** 시험에서 작은 값을 쓴다 */
  countMs?: number
  removeMs?: number
  copyMs?: number
  /** 복사를 멈추라고 한 뒤 서버를 기다리는 시간. 두 번 이만큼 지나면 스스로 끝낸다 */
  stopMs?: number
  /** uid를 묻고 기다리는 시간 */
  uidMs?: number
}

type WorkFailure = 'need-admin' | 'unsafe-folder' | 'invalid-name' | 'exists' | 'permission' | 'not-found' | 'busy' | 'protected' | 'changed' | 'stale' | 'no-command' | 'disconnected' | 'cancelled' | 'folder-over' | 'same-file' | 'unknown' | 'broken' | 'failed'

class WorkError extends Error {
  readonly kind: WorkFailure
  constructor(kind: WorkFailure, message: string) {
    super(message)
    this.kind = kind
  }
}

/** adminRoute와 관리자 통로가 던지는 것의 말 */
const ADMIN_MESSAGES: Partial<Record<string, string>> = {
  'need-admin': '관리자 권한이 필요해요',
  'mac-protected': '맥이 이 폴더를 보호하고 있어요',
  'admin-denied': '관리자 권한으로도 할 수 없어요',
  'no-admin': '이 서버에서는 관리자 권한을 쓸 수 없어요',
  'sudo-unusable': '이 서버의 sudo는 앱에서 쓸 수 없어요'
}

const gone = (): WorkError => new WorkError('not-found', '없어졌어요')
const exists = (): WorkError => new WorkError('exists', '같은 이름이 있어요')
const stoppedCopy = (): WorkError => new WorkError('cancelled', '복사를 멈췄어요')
/** 그만두라고 했으면 다음 단계로 가지 않는다 */
const halt = (signal: AbortSignal): void => {
  if (signal.aborted) throw stoppedCopy()
}
const intoItself = (): WorkError => new WorkError('same-file', '폴더를 자기 안에는 붙여넣을 수 없어요')
/** 삭제하려고 살펴보는 것을 그만뒀으면 다음 것을 묻지 않는다 */
const haltLook = (signal: AbortSignal): void => {
  if (signal.aborted) throw new WorkError('cancelled', '그만뒀어요')
}
const busyNow = (): WorkError => new WorkError('busy', '저장하는 중이에요')
const noCommand = (): WorkError => new WorkError('no-command', '이 서버에서는 할 수 없어요')
/** 앱에서 지우거나 이름을 바꾸지 않는 곳 */
const protect = (why: string, verb: Verb = '지우지'): WorkError => new WorkError('protected', `이 폴더는 앱에서 ${verb} 않아요. ${why}`)
const DENY_WHY = '서버가 켜지지 않거나 다시 들어갈 수 없게 될 수 있어서'
type Verb = '지우지' | '이름을 바꾸지'
const WHY = {
  top: '서버가 쓰는 폴더예요',
  home: '로그인 폴더나 그 위의 폴더예요',
  mounted: '안에 다른 디스크가 연결돼 있어요'
} as const

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`)
const statusOf = (error: unknown): number | undefined => (error instanceof SftpError ? error.status : undefined)
/** 맥의 데이터 디스크 자리를 거친 이름과 대소문자만 다른 이름은 같은 곳이다. 명령을 못 돌리는 계정은 글자로 이만큼만 본다 */
const plain = (path: string): string => (path.replace(/^\/System\/Volumes\/Data(?=\/|$)/i, '') || '/').normalize('NFC').toLowerCase()
const denied = (error: unknown): boolean =>
  statusOf(error) === SFTP_STATUS.permissionDenied || ((error instanceof FileError || error instanceof WorkError) && error.kind === 'permission')
const tempName = (): string => `.infradesk-${randomBytes(12).toString('hex')}`
const newMarks = (): OpMarks => ({ start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` })

/** 글을 돌리고 SFTP를 쓰는 손: 로그인한 사용자의 것이거나 root의 것 */
interface Hands {
  session: Session
  run(script: Script, limits: { signal: AbortSignal; timeoutMs: number }): Promise<CommandResult>
  /** from을 새 임시 폴더 temp 안의 item으로 베낀다. 그만두면 서버의 cp를 멈추고 임시 폴더를 지운다 */
  copy(from: string, temp: string, item: string, signal: AbortSignal): Promise<void>
}

interface Context {
  session: Session
  connection: VerifiedConnection
  server: Server
}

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

/** 살펴볼 때 적은 것. 지우기 전에 같은 것인지 견준다 */
interface Looked {
  seen: Seen
  /** 손댈 자리. 관리자 권한이면 링크를 모두 푼 진짜 경로 */
  at: string
  /** 명령을 돌릴 수 있을 때만 */
  inode?: string
}

const changedNow = (): WorkError => new WorkError('changed', '그사이 바뀌었어요. 다시 골라 주세요')
const inodesIn = (out: string): Map<number, string> => new Map([...out.matchAll(/^ino (\d+) (\d+)$/gm)].map((found) => [Number(found[1]), found[2]!]))

/** 차례를 지킨 답. 한 번에 max개까지만 묻는다. 하나라도 실패하면 더 묻지 않는다 */
async function mapLimit<T, R>(items: T[], max: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const made = new Array<R>(items.length)
  let next = 0
  let failed = false
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const at = next++
      try {
        made[at] = await work(items[at]!)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(max, items.length) }, worker))
  return made
}

/** 살펴보는 동안 한 번만 묻고 다시 쓰는 것 */
interface Asked {
  /** 폴더의 진짜 경로. session마다 따로 */
  real(session: Session, folder: string): Promise<string | undefined>
  home(session: Session): Promise<{ home: string; real: string }>
}

function askedOnce(): Asked {
  const folders = new WeakMap<Session, Map<string, Promise<string | undefined>>>()
  let home: Promise<{ home: string; real: string }> | undefined
  return {
    real(session, folder) {
      const known = folders.get(session) ?? new Map<string, Promise<string | undefined>>()
      folders.set(session, known)
      let asked = known.get(folder)
      if (!asked) {
        asked = session.realpath(folder).then(
          (real) => (typeof real === 'string' ? real : undefined),
          () => undefined
        )
        known.set(folder, asked)
      }
      return asked
    },
    home: (session) => (home ??= homeOf(session))
  }
}

/** 로그인한 사용자의 로그인 폴더. 관리자 통로가 아니라 평소의 세션에 묻는다 */
async function homeOf(session: Session): Promise<{ home: string; real: string }> {
  const home = await loginFolder(session)
  const real = await session.realpath(home)
  return { home, real: typeof real === 'string' ? real : home }
}

/** 겹치는 것을 버리고, 다른 것의 안에 있는 것은 바깥 것만 */
const outermost = (paths: string[]): string[] => {
  const all = [...new Set(paths)]
  return all.filter((path) => !all.some((other) => other !== path && inside(path, other)))
}

export function createFileWork({ use, server: serverOf, log, limits, busy, moved, admin, countMs = removeCountMs, removeMs = removeMaxMs, copyMs = copyTreeMaxMs, stopMs = sftpOpenTimeoutMs, uidMs = sftpOpenTimeoutMs }: FileWorkOptions) {
  /** 서버마다 살펴보고 있는 삭제 하나 */
  const looking = new Map<string, AbortController>()
  /** 서버마다 지우려고 물어 둔 것 하나 */
  const asked = new Map<string, { ticket: number; server: Server; items: RemoveItem[]; cancel: AbortController; admin: boolean; root?: { home: string }; looked: Looked[]; commands: boolean }>()
  /** 지우는 중인 것의 수 */
  let removingNow = 0
  /** 권한이 없어서 일부만 지운 것. 다시 지우면 관리자 권한으로 */
  const partial = new Set<string>()
  /** 서버마다 도는 붙여넣기. 시작하자마자 올려서 어느 단계에서든 그만둘 수 있다 */
  const copying = new Map<string, Set<AbortController>>()
  let tickets = 0

  const targetOf = (server: Server, connection: VerifiedConnection): Target => ({ connection, server: { id: server.id, name: server.name }, log })

  const lost = (): Result<never> => fail('disconnected', '연결이 끊겼어요')

  /**
   * 끊겼는지 통로에 하나 물어본다. 끊긴 직후에는 명령의 채널이 먼저 실패하고 통로는 아직 살아 보일 수 있다.
   * 명령만 막은 서버는 답한다
   */
  async function cutOff(session: Session | undefined): Promise<boolean> {
    if (!session) return false
    if (session.dead) return true
    return session.realpath('.').then(
      () => false,
      (error: unknown) => session.dead || statusOf(error) === undefined
    )
  }

  async function run<T>(serverId: string, work: (session: Session, connection: VerifiedConnection, server: Server) => Promise<T>): Promise<Result<T>> {
    const server = serverOf(serverId)
    if (!server) return fail('failed', '서버를 찾을 수 없어요')
    let session: Session | undefined
    try {
      return { ok: true, value: await use(server, (opened, connection) => work((session = opened), connection, server)) }
    } catch (error) {
      // 명령이 돌지 않았거나 끝을 못 본 것은 끊겨서일 수 있다
      if (error instanceof WorkError) return (error.kind === 'no-command' || error.kind === 'failed') && (await cutOff(session)) ? lost() : fail(error.kind, error.message)
      if (denied(error)) return fail('permission', '권한이 없어요')
      const said = error instanceof FileError ? ADMIN_MESSAGES[error.kind] : undefined
      if (said) return fail((error as FileError).kind, said)
      if (error instanceof FileError && error.kind === 'disconnected') return lost()
      if (statusOf(error) === SFTP_STATUS.noSuchFile || (error instanceof FileError && error.kind === 'not-found')) return fail('not-found', '없어졌어요')
      if (await cutOff(session)) return lost()
      return fail('failed', '하지 못했어요')
    }
  }

  /** 글 하나를 돌리고 start를 본 출력을 돌려준다. 돌지 않았으면 no-command, 끝을 모르면 exit가 null */
  async function said(hands: Pick<Hands, 'run'>, script: Script, marks: OpMarks, timeoutMs: number, signal = new AbortController().signal): Promise<{ exit: number | null; out: string; done: boolean }> {
    const ran = await hands.run(script, { signal, timeoutMs })
    if (!ran.ok) {
      if (ran.code === 'refused') throw noCommand()
      return { exit: null, out: '', done: false }
    }
    if (ran.exit !== null && !ran.stdout.includes(`${marks.start}\n`)) throw noCommand()
    return { exit: ran.exit, out: ran.stdout, done: ran.exit === 0 && ran.stdout.includes(`${marks.done}\n`) }
  }

  const userHands = ({ session, connection, server }: Context): Hands => {
    const target = targetOf(server, connection)
    return {
      session,
      run: (script, options) => runScript(target, script, options),
      copy: (from, temp, item, signal) => copy(target, from, temp, item, signal)
    }
  }
  const rootHands = (root: AdminWork): Hands => ({
    session: root.session,
    run: (script, options) => root.run(script, options),
    copy: (from, temp, item, signal) => rootCopy(root, from, temp, item, signal)
  })

  /** 연결마다 한 번 묻는다 */
  const uids = new WeakMap<VerifiedConnection, number>()

  /** 로그인한 계정의 uid. 알 수 없으면(명령을 막은 계정, 느린 서버) undefined이고, 부른 쪽은 root로 여긴다 */
  async function loginUid(context: Context): Promise<number | undefined> {
    const known = uids.get(context.connection)
    if (known !== undefined) return known
    const marks = newMarks()
    const ran = await userHands(context)
      .run(uidScript(marks), { signal: new AbortController().signal, timeoutMs: uidMs })
      .catch(() => undefined)
    // 명령을 막은 계정과 다르다. 느리거나 답을 못 받은 것을 막힌 것으로 여기면 살펴보는 것 없이 지나간다
    if (ran && !ran.ok && ran.code !== 'refused') throw new WorkError('failed', '서버가 제때 답하지 않아서 하지 않았어요. 다시 해 주세요')
    const done = ran?.ok && ran.exit === 0 && ran.stdout.includes(`${marks.start}\n`) && ran.stdout.includes(`${marks.done}\n`)
    const found = done ? /^uid (\d+)$/m.exec(ran.stdout)?.[1] : undefined
    if (found === undefined) return undefined
    uids.set(context.connection, Number(found))
    return Number(found)
  }

  /**
   * 로그인한 사용자의 권한으로 해 보고, 권한이 없을 때만 need-admin. asAdmin은 사용자가 창에서 그러라고 한 것이다.
   * at은 하려던 자리. refuse는 관리자 권한이어도 안 되는 것이면 비밀번호를 묻기 전에 던진다. reading은 바꾸지 않고 살펴보기만 한다
   */
  async function elevated<T>(asAdmin: boolean, context: Context, at: string, work: (hands: Hands, uid?: number) => Promise<T>, refuse?: () => Promise<void>, reading = false): Promise<T> {
    const { server, session, connection } = context
    if (!asAdmin) {
      try {
        return await work(userHands(context))
      } catch (error) {
        if (!denied(error)) throw error
        await refuse?.()
        await admin.route(server, session, connection, at)
        throw new WorkError('need-admin', '관리자 권한이 필요해요')
      }
    }
    const { uid } = await admin.route(server, session, connection, at)
    return admin.run(server, connection, (root) => work(rootHands(root), uid ?? 0), reading)
  }

  /** root로 손대기 전에: path가 든 폴더의 진짜 자리를 찾아 그 안의 path를 돌려준다(ssh/admin/resolve.ts) */
  async function rootPath(hands: Hands, uid: number, path: string, siblings: string[] = [], signal?: AbortSignal): Promise<string> {
    const found = await resolveFolder(hands.run, path, { uid, siblings, signal, timeoutMs: removeMs })
    if (signal) haltLook(signal)
    if ('path' in found) return found.path
    if (found.failure === 'no-command') throw noCommand()
    if (found.failure === 'unsafe-folder') throw new WorkError('unsafe-folder', unsafeReason(parentOf(path) || '/', found.at))
    if (found.failure === 'gone') throw gone()
    throw new WorkError('failed', '하지 못했어요')
  }

  /**
   * 지우거나 이름을 바꾸기 전의 글을 나눠 돌린다. 하나라도 끝까지 돌지 못하면 거절한다. 돌려주는 것은 번호마다의 inode와,
   * 로그인 폴더나 지우지 않는 곳과 같은 폴더이거나 연결된 디스크가 있는 것의 까닭
   */
  async function place(hands: Hands, paths: string[], root: { home: string } | undefined, verb: Verb = '지우지', signal?: AbortSignal): Promise<{ inodes: Map<number, string>; refused: Map<number, WorkError> }> {
    const inodes = new Map<number, string>()
    const refused = new Map<number, WorkError>()
    for (const part of batches(paths)) {
      const marks = newMarks()
      const ran = await said(hands, placeScript(part.paths, part.first, marks, root), marks, removeMs, signal)
      if (signal) haltLook(signal)
      if (!ran.done) throw new WorkError('failed', '살펴보지 못해서 하지 않았어요')
      for (const [, why, index] of ran.out.matchAll(/^(deny|home|mounted) (\d+)$/gm)) {
        // 연결된 디스크는 지울 때만 본다
        if (why === 'mounted' && verb !== '지우지') continue
        const error = why === 'deny' ? new WorkError('protected', `${DENY_WHY} 앱에서는 ${verb} 않아요`) : protect(why === 'home' ? WHY.home : WHY.mounted, verb)
        if (!refused.has(Number(index))) refused.set(Number(index), error)
      }
      for (const [index, inode] of inodesIn(ran.out)) inodes.set(index, inode)
    }
    return { inodes, refused }
  }

  // ── 새로 만들기 ──

  const create = (serverId: string, folder: string, typed: string, kind: 'file' | 'dir', asAdmin = false): Promise<Result<string>> =>
    run(serverId, async (session, connection, server) => {
      const checked = checkFileName(typed)
      if (!checked.ok) throw new WorkError('invalid-name', checked.message)
      const path = joinPath(folder, checked.name)
      return elevated(asAdmin, { session, connection, server }, path, async (hands, uid) => {
        const using = hands.session
        const at = uid === undefined ? path : await rootPath(hands, uid, path)
        const into = uid === undefined ? folder : parentOf(at)
        if (uid !== undefined) admin.confirm(serverId, folder)
        // 바이트는 달라도 눈에 같은 이름이 있으면 만들지 않는다. 목록을 못 읽는 폴더는 서버의 답에 맡긴다
        const there = await namesIn(using, into, limits).catch(() => undefined)
        if (there?.keys.has(sameNameKey(checked.name))) throw exists()
        try {
          if (kind === 'dir') await using.mkdir(at)
          else {
            const handle = await using.createNew(at)
            if (Buffer.isBuffer(handle)) await using.closeHandle(handle)
          }
        } catch (error) {
          if (statusOf(error) === SFTP_STATUS.failure && (await lstat(using, at))) throw exists()
          throw error
        }
        return path
      })
    })

  // ── 이름 바꾸기 ──

  const rename = (serverId: string, path: string, typed: string, asAdmin = false): Promise<Result<Renamed>> =>
    run(serverId, async (session, connection, server) => {
      const folder = parentOf(path)
      const old = baseName(path)
      const same = { from: path, to: path, realFrom: path, realTo: path }
      if (typed === old) return same
      const checked = checkFileName(typed)
      if (!checked.ok) throw new WorkError('invalid-name', checked.message)
      const name = checked.name
      if (name === old) return same
      if (busy(serverId, path)) throw busyNow()
      const to = joinPath(folder, name)
      const context = { session, connection, server }
      return elevated(asAdmin, context, path, async (hands, uid) => {
        const using = hands.session
        const source = await need(using, path)
        // 옮기면 지운 것과 같다. 삭제와 같은 곳은 바꾸지 않는다
        const login = uid === undefined ? await loginUid(context) : undefined
        const asRoot = uid !== undefined || (isProtected(await realOf(using, path)) && !(login ?? 0))
        await guard(using, session, path, source.kind, asRoot, '이름을 바꾸지')
        const at = uid === undefined ? path : await rootPath(hands, uid, path)
        const toAt = joinPath(parentOf(at), name)
        // 글자가 달라도 같은 폴더면 바꾸지 않는다. 명령을 돌릴 수 있을 때
        if (uid !== undefined || login !== undefined) {
          const { refused } = await place(hands, [at], uid !== undefined || login === 0 ? { home: (await homeOf(session)).real } : undefined, '이름을 바꾸지')
          for (const error of refused.values()) throw error
        }
        if (uid !== undefined) admin.confirm(serverId, folder)
        const there = await namesIn(using, parentOf(at), limits).catch(() => undefined)
        if (there?.names.some((other) => other !== old && sameNameKey(other) === sameNameKey(name))) throw exists()
        const realFrom = await realOf(using, at)
        const renamed: Renamed = { from: path, to, realFrom, realTo: joinPath(parentOf(realFrom), name) }
        try {
          await renameNew(using, at, toAt)
        } catch (error) {
          if (statusOf(error) !== SFTP_STATUS.failure) throw error
          const taken = await lstat(using, toAt)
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
          await using.posixRename(at, toAt)
        }
        moved(serverId, renamed)
        return renamed
      }, () => guard(session, session, path, 'dir', true, '이름을 바꾸지'))
    })

  // ── 삭제 ──

  /**
   * 앱에서 지우거나 이름을 바꾸지 않는 곳. SFTP만으로 보는 싼 검사라 폴더를 훑기 전에 한다. 마지막 링크는 따라가지 않는다(링크는 링크만 지운다). asRoot면 더 많다.
   * login은 평소의 세션
   */
  async function guard(session: Session, login: Session, path: string, kind: ItemKind, asRoot: boolean, verb: Verb = '지우지', asked = askedOnce()): Promise<void> {
    // 안을 볼 수 없는 폴더의 것은 받은 경로로 본다
    const folder = await asked.real(session, parentOf(path))
    const real = folder === undefined ? path : joinPath(folder, baseName(path))
    for (const at of [path, real]) if (plain(at) === '/' || parentOf(plain(at)) === '/') throw protect(WHY.top, verb)
    const denyNow = (): WorkError => new WorkError('protected', `${DENY_WHY} 앱에서는 ${verb} 않아요`)
    if (asRoot && isProtected(real)) throw denyNow()
    const keys = PROTECTED_KEYS.filter((key) => plain(real).endsWith(`/${key}`))
    if (kind !== 'dir' && !keys.length) return
    const home = await asked.home(login)
    for (const at of [home.home, home.real]) {
      if (keys.some((key) => plain(real) === joinPath(plain(at), key))) throw denyNow()
      if (kind === 'dir' && inside(plain(at), plain(real))) throw protect(WHY.home, verb)
    }
  }

  const removeLook = (serverId: string, paths: string[], asAdmin = false): Promise<Result<RemoveLook>> => {
    // 새로 살펴보면 앞의 것은 그만둔다. 부른 바로 뒤의 취소도 듣게 여기서 올린다
    looking.get(serverId)?.abort()
    const stop = new AbortController()
    looking.set(serverId, stop)
    return run(serverId, async (session, connection, server) => {
      haltLook(stop.signal)
      const all = outermost(paths)
      const context = { session, connection, server }
      const login = asAdmin ? undefined : await loginUid(context)
      // 모르면 root로 여긴다
      const byRoot = asAdmin || !login
      const home = askedOnce()
      const refuse = async (): Promise<void> => {
        for (const path of all) await guard(session, session, path, 'dir', true, '지우지', home)
      }
      let looked: Looked[] = []
      let commands = false
      let rootHome: { home: string } | undefined
      const look = async (hands: Hands, uid?: number): Promise<RemoveItem[]> => {
        haltLook(stop.signal)
        const asked: Asked = { real: askedOnce().real, home: home.home }
        const found = (
          await mapLimit(all, removeLookParallel, async (path) => {
            haltLook(stop.signal)
            const seen = await lstat(hands.session, path)
            return seen && { path, seen }
          })
        ).filter((one) => one !== undefined)
        await mapLimit([...new Set(found.map(({ path }) => parentOf(path)))], removeLookParallel, (folder) => asked.real(hands.session, folder))
        // 지우지 않는 곳을 먼저 본다. 남이 바꿀 수 있는 폴더의 것은 root의 글을 돌리기 전에 거절한다
        for (const { path, seen } of found) {
          haltLook(stop.signal)
          await guard(hands.session, session, path, seen.kind, byRoot, '지우지', asked)
        }
        const at = new Map<string, string>(found.map(({ path }) => [path, path]))
        if (uid !== undefined) {
          // 진짜 경로와 남이 바꿀 수 없는지는 폴더마다 한 번만 묻는다
          const folders = new Map<string, string[]>()
          for (const { path } of found) folders.set(parentOf(path), [...(folders.get(parentOf(path)) ?? []), path])
          for (const inFolder of folders.values()) {
            for (const part of batches(inFolder)) {
              haltLook(stop.signal)
              const real = parentOf(await rootPath(hands, uid, part.paths[0]!, part.paths.slice(1).map(baseName), stop.signal))
              for (const path of part.paths) at.set(path, joinPath(real, baseName(path)))
            }
          }
        }
        const items: RemoveItem[] = found.map(({ path, seen }) => ({ path, kind: seen.kind }))
        looked = found.map(({ path, seen }) => ({ seen, at: at.get(path)! }))
        // 명령을 돌릴 수 있는지 모르면 글을 돌리지 않는다
        commands = asAdmin || login !== undefined
        if (!items.length || !commands) return items
        const paths = looked.map((one) => one.at)
        const { inodes, refused } = await place(hands, paths, rootHome, '지우지', stop.signal)
        for (const error of refused.values()) throw error
        looked.forEach((one, index) => (one.inode = inodes.get(index)))
        // 폴더를 훑는 것은 지워도 되는 곳만
        let out = ''
        const deadline = Date.now() + countMs
        for (const part of batches(paths)) {
          const marks = newMarks()
          const ran = await hands.run(accessScript(part.paths, marks, uid !== undefined), { signal: stop.signal, timeoutMs: Math.max(1, deadline - Date.now()) })
          haltLook(stop.signal)
          // 시간을 넘긴 큰 폴더는 지울 수 있어야 한다(세기가 "다 세지 못했어요"가 된다). 글이 아예 돌지 못한 것은 거절한다
          if (ran.ok ? ran.exit === null : ran.code === 'timeout') break
          if (!ran.ok || !ran.stdout.includes(`${marks.done}\n`)) throw new WorkError('failed', '살펴보지 못해서 하지 않았어요')
          out += ran.stdout
        }
        if (!asAdmin && login !== 0 && (/^blocked$/m.test(out) || all.some((path) => partial.has(`${serverId}\0${path}`)))) {
          await refuse()
          // 관리자 권한을 쓸 수 없는 계정이면 지울 수 있는 만큼만
          const admins = await admin.route(server, session, connection, parentOf(all[0]!)).then(
            () => true,
            () => false
          )
          if (admins) throw new WorkError('need-admin', '관리자 권한이 필요해요')
        }
        return items
      }
      if (byRoot) rootHome = { home: (await home.home(session)).real }
      const items = await elevated(
        asAdmin,
        context,
        parentOf(all[0]!),
        look,
        refuse,
        true
      )
      if (!items.length) throw gone()
      haltLook(stop.signal)
      forget(serverId)
      const ticket = ++tickets
      asked.set(serverId, { ticket, server, items, looked, commands, cancel: new AbortController(), admin: asAdmin, ...(rootHome && { root: rootHome }) })
      return { ticket, items, ...(asAdmin && { admin: true as const }) }
    })
  }

  function forget(serverId: string): void {
    asked.get(serverId)?.cancel.abort()
    asked.delete(serverId)
  }

  /** 창을 닫았거나 [취소]를 눌렀다. 살펴보던 것과 세던 것을 그만둔다 */
  function removeDrop(serverId: string): void {
    looking.get(serverId)?.abort()
    forget(serverId)
  }

  const removeCount = (serverId: string, ticket: number): Promise<Result<RemoveCount>> =>
    run(serverId, async (session, connection, server) => {
      const mine = asked.get(serverId)
      if (mine?.ticket !== ticket) throw new WorkError('stale', '다시 골라 주세요')
      const scans = mine.admin || (await loginUid({ session, connection, server })) !== undefined
      const count = async (hands: Hands): Promise<RemoveCount> => {
        const each: NonNullable<RemoveCount['each']> = []
        const sizes = await mapLimit([...mine.items.entries()], removeLookParallel, async ([index, { kind }]) =>
          kind === 'dir' || mine.cancel.signal.aborted ? 0 : ((await lstat(hands.session, mine.looked[index]!.at))?.size ?? 0)
        )
        for (const [index, { kind }] of mine.items.entries()) {
          const path = mine.looked[index]!.at
          if (mine.cancel.signal.aborted) throw new WorkError('cancelled', '그만뒀어요')
          if (kind !== 'dir') {
            each.push({ files: 1, bytes: sizes[index]! })
            continue
          }
          const marks = newMarks()
          const counted = scans ? await said(hands, countScript(path, removeCountMax, marks, mine.admin), marks, countMs, mine.cancel.signal).catch(() => undefined) : undefined
          const files = /^files +(\d+)$/m.exec(counted?.out ?? '')?.[1]
          const kb = /^kb (\d+)$/m.exec(counted?.out ?? '')?.[1]
          each.push({
            files: Number(files ?? 0),
            bytes: Number(kb ?? 0) * 1024,
            ...((!counted?.done || files === undefined) && { unknown: true }),
            ...(Number(files ?? 0) > removeCountMax && { over: true })
          })
        }
        const total: RemoveCount = { files: 0, bytes: 0, each }
        for (const one of each) {
          total.files += one.files
          total.bytes += one.bytes
          if (one.unknown) total.unknown = true
        }
        if (total.files > removeCountMax) total.over = true
        return total
      }
      return mine.admin ? admin.run(server, connection, (root) => count(rootHands(root)), true) : count(userHands({ session, connection, server }))
    })

  async function removeOne(hands: Hands, login: Session, { path: shown, kind }: RemoveItem, { seen, inode, at: looked }: Looked, root: { home: string } | undefined, uid?: number): Promise<void> {
    const using = hands.session
    const path = looked
    const now = await lstat(using, path)
    // 이미 없으면 바라던 대로다
    if (!now) return
    // 폴더의 고친 때는 바로 아래에 생기거나 없어지면 바뀐다. 더 깊은 곳은 견주지 않는다
    if (now.kind !== kind || now.size !== seen.size || now.modifiedAt !== seen.modifiedAt || now.uid !== seen.uid) throw changedNow()
    await guard(using, login, shown, kind, root !== undefined)
    // 본 뒤에 가는 길의 링크가 다른 곳을 가리키게 됐으면 하지 않는다
    if (uid !== undefined && (await rootPath(hands, uid, shown)) !== looked) throw changedNow()
    if (kind !== 'dir') return using.unlink(path)
    // 빈 폴더는 이것으로 끝난다. 연결된 디스크의 자리(빈 폴더)는 서버가 거절한다
    try {
      return await using.rmdir(path)
    } catch (error) {
      if (statusOf(error) !== SFTP_STATUS.failure) throw error
    }
    const marks = newMarks()
    const ran = await said(hands, removeScript(parentOf(path), baseName(path), marks, root, inode), marks, removeMs)
    if (ran.done) return
    if (ran.exit === OP_EXIT.protected) throw protect(WHY.home)
    if (ran.exit === OP_EXIT.mounted) throw protect(WHY.mounted)
    if (ran.exit === OP_EXIT.changed) throw changedNow()
    if (ran.exit === OP_EXIT.noFolder) throw new WorkError('permission', '권한이 없어요')
    if (ran.exit === OP_EXIT.partial) throw new WorkError('permission', '권한이 없어서 일부만 지웠어요')
    throw new WorkError('unknown', '삭제가 끝났는지 확인하지 못했어요')
  }

  /** 다 잘되지 못한 복사·삭제. 끝나면 끄려고 기다릴 때 본다. 사용자가 그만둔 것은 세지 않는다 */
  const failed = { copy: { count: 0, serverId: '', message: '' }, remove: { count: 0, serverId: '', message: '' } }
  const failedWork = (kind: keyof typeof failed, serverId: string, message: string): void => void (failed[kind] = { count: failed[kind].count + 1, serverId, message })

  /** 부른 때부터 결과를 적을 때까지 도는 삭제로 센다 */
  async function remove(serverId: string, ticket: number): Promise<Result<Removed>> {
    removingNow++
    try {
      const done = await removing(serverId, ticket)
      if (!done.ok) {
        if (done.code !== 'cancelled') failedWork('remove', serverId, done.message)
      } else if (done.value.failed[0]) failedWork('remove', serverId, done.value.failed[0].message)
      return done
    } finally {
      removingNow--
    }
  }

  const removing = (serverId: string, ticket: number): Promise<Result<Removed>> =>
    run(serverId, async (session, connection, server) => {
      const mine = asked.get(serverId)
      // 번호는 한 번만 듣는다
      if (mine?.ticket !== ticket) throw new WorkError('stale', '다시 골라 주세요')
      forget(serverId)
      if (!sameBound(boundTo(mine.server), boundTo(server))) throw new WorkError('stale', '서버 정보가 바뀌었어요')
      if (mine.items.some(({ path }) => busy(serverId, path))) throw busyNow()
      const all = async (hands: Hands, uid?: number): Promise<Removed> => {
        const result: Removed = { removed: [], failed: [] }
        // 그사이 같은 이름의 다른 것이 됐는지, 지우지 않는 곳이 됐는지. 명령을 돌릴 수 없으면 크기와 고친 때로만 본다
        const { inodes, refused } = mine.commands ? await place(hands, mine.looked.map(({ at }) => at), mine.root) : { inodes: new Map<number, string>(), refused: new Map<number, WorkError>() }
        for (const [index, item] of mine.items.entries()) {
          try {
            const why = refused.get(index)
            if (why) throw why
            const before = mine.looked[index]!
            const now = inodes.get(index)
            if (before.inode && now && now !== before.inode) throw changedNow()
            await removeOne(hands, session, item, before, mine.root, uid)
            result.removed.push(item.path)
            partial.delete(`${serverId}\0${item.path}`)
          } catch (error) {
            // 끊겼거나 끝을 모르면 더 하지 않는다. 상태 없는 실패는 끊긴 것인지 물어본다
            if ((error instanceof WorkError && error.kind === 'unknown') || (statusOf(error) === undefined && (await cutOff(hands.session)))) throw new WorkError('unknown', '삭제가 끝났는지 확인하지 못했어요')
            if (denied(error) && !mine.admin) partial.add(`${serverId}\0${item.path}`)
            const message = error instanceof WorkError ? error.message : statusOf(error) === SFTP_STATUS.permissionDenied ? '권한이 없어요' : '지우지 못했어요'
            result.failed.push({ path: item.path, message })
          }
        }
        return result
      }
      if (!mine.admin) return all(userHands({ session, connection, server }))
      const { uid } = await admin.route(server, session, connection, parentOf(mine.items[0]!.path))
      return admin.run(server, connection, (root) => all(rootHands(root), uid ?? 0), false)
    })

  // ── 복사 ──

  const pasteLook = (serverId: string, sources: string[], folder: string, asAdmin = false): Promise<Result<PasteLook[]>> =>
    run(serverId, (login, connection, server) => elevated(asAdmin, { session: login, connection, server }, folder, async ({ session }) => {
      const into = await session.realpath(folder)
      // 몇 개씩 나란히. 답의 차례는 고른 차례이고, 실패하면 차례가 가장 앞선 것의 까닭을 말한다
      const inTurn = limited(pasteLookParallel)
      const all = outermost(sources)
      let failedAt = all.length
      const looked = await Promise.allSettled(
        all.map((source, index) =>
          inTurn(async (): Promise<PasteLook | undefined> => {
            if (index > failedAt) return undefined
            try {
              const { uid: _uid, ...from } = await need(session, source)
              const realSource = await realOf(session, source)
              if (from.kind === 'dir' && typeof into === 'string' && inside(into, realSource)) throw intoItself()
              const name = baseName(source)
              const dest = await lstat(session, joinPath(folder, name))
              const same = typeof into === 'string' && joinPath(into, name) === realSource
              return { source, name, from, same, ...(dest && { to: { kind: dest.kind, size: dest.size, modifiedAt: dest.modifiedAt } }) }
            } catch (error) {
              failedAt = Math.min(failedAt, index)
              throw error
            }
          })
        )
      )
      const found: PasteLook[] = []
      for (const one of looked) {
        if (one.status === 'rejected') throw one.reason
        if (one.value) found.push(one.value)
      }
      return found
    }))

  /** from을 새 임시 폴더 temp 안의 item으로 베낀다. 그만두면 서버의 cp를 멈추고 임시 폴더를 지운다 */
  async function copy(target: Target, from: string, temp: string, item: string, signal: AbortSignal): Promise<void> {
    halt(signal)
    const marks = newMarks()
    const channel = await openStdinScript(target, copyScript(from, temp, item, marks), sftpOpenTimeoutMs)
    if (typeof channel === 'string') {
      halt(signal)
      throw noCommand()
    }
    let stopped = false
    let cut: NodeJS.Timeout | undefined
    let giveUp: (() => void) | undefined
    // OpenSSH는 자식이 살아 있으면 닫으라는 말에도 답하지 않는다. 기다리다 스스로 끝낸다
    const close = (): void => {
      channel.close()
      clearTimeout(cut)
      cut = setTimeout(() => giveUp?.(), stopMs)
    }
    const stop = (): void => {
      if (stopped) return
      stopped = true
      // 입력을 닫으면 서버가 치우고 끝낸다. 답이 없으면 채널을 닫는다
      channel.end()
      cut = setTimeout(close, stopMs)
    }
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(stop, copyMs)
    let out = ''
    // SFTP만 주는 계정은 무엇을 보내도 입력을 기다리며 아무 말이 없다
    const silent = setTimeout(() => !out.includes(marks.start) && close(), sftpOpenTimeoutMs)
    const exit = await new Promise<number | null>((resolve) => {
      let code: number | null = null
      giveUp = () => resolve(code)
      channel
        .on('data', (data: Buffer) => (out = `${out}${data.toString('utf8')}`.slice(-4096)))
        .on('exit', (given: number | null) => (code = given))
        .on('error', () => {})
        .on('close', (given?: number | null) => resolve(given ?? code))
      channel.stderr.on('data', () => {}).on('error', () => {})
      // 채널이 열리는 동안 그만두라고 했다
      if (signal.aborted) stop()
    })
    clearTimeout(timer)
    clearTimeout(silent)
    clearTimeout(cut)
    signal.removeEventListener('abort', stop)
    finished(exit, out, marks, stopped)
  }

  /** 복사의 글이 어떻게 끝났는지 */
  function finished(exit: number | null, out: string, marks: OpMarks, stopped: boolean): void {
    if (exit === 0 && out.includes(`${marks.done}\n`)) return
    // 멈추라고 했는데 서버가 끝났다는 말이 없다. 치웠는지 모른다
    if (stopped && exit === null) throw new WorkError('unknown', '복사를 멈췄는데 서버가 답하지 않아요. 붙일 폴더에 임시 폴더(.infradesk-…)가 남았을 수 있어요')
    if (stopped) throw stoppedCopy()
    if (!out.includes(`${marks.start}\n`)) throw noCommand()
    if (exit === null) throw new WorkError('disconnected', '연결이 끊겨서 복사하지 못했어요')
    if (exit === OP_EXIT.noSource) throw gone()
    if (exit === OP_EXIT.inside) throw intoItself()
    if (exit === OP_EXIT.notPrivate) throw new WorkError('failed', '이 디스크에서는 나만 쓰는 임시 폴더를 만들 수 없어서 복사하지 않았어요')
    throw new WorkError('failed', '복사하지 못했어요. 권한이 없거나 디스크가 꽉 찼을 수 있어요')
  }

  /** root로 베낀다. 그만두면 입력을 닫아 copyScript가 cp를 멈추게 한다 */
  async function rootCopy(root: AdminWork, from: string, temp: string, item: string, signal: AbortSignal): Promise<void> {
    halt(signal)
    const marks = newMarks()
    const stopper = new AbortController()
    const stop = (): void => stopper.abort()
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(stop, copyMs)
    try {
      const ran = await root.run(copyScript(from, temp, item, marks, true), { signal: new AbortController().signal, timeoutMs: copyMs + sftpOpenTimeoutMs, stop: stopper.signal })
      const out = ran.ok ? ran.stdout : ''
      finished(ran.ok ? ran.exit : null, out, marks, stopper.signal.aborted)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }

  const discard = async (hands: Hands, path: string): Promise<void> => {
    const marks = newMarks()
    await said(hands, discardScript(path, marks), marks, removeMs).catch(() => {})
  }

  /** 파일 위에 파일. 저장과 같은 글로 덮어써서 있던 파일의 inode, 소유자, 권한이 남는다 */
  async function overwrite(hands: Hands, source: string, dest: string, signal: AbortSignal, uid?: number): Promise<void> {
    const { session } = hands
    // 임시 파일과 사본은 붙일 폴더 안의 나만 들어가는 폴더에. /tmp는 큰 파일이면 작을 수 있다
    const temp = joinPath(parentOf(dest), tempName())
    const [item, spare] = [tempName(), tempName()]
    const [fresh, backup] = [joinPath(temp, item), joinPath(temp, spare)]
    let keep = false
    try {
      await hands.copy(source, temp, item, signal)
      halt(signal)
      const marks = newMarks()
      const sums = await said(hands, sumsScript(source, fresh, dest, marks, uid !== undefined), marks, removeMs)
      if (sums.exit === OP_EXIT.sameFile) throw new WorkError('same-file', '같은 파일이라 덮어쓰지 않았어요')
      const next = /^new (\d+ \d+)$/m.exec(sums.out)?.[1]
      const expected = /^old (\d+ \d+)$/m.exec(sums.out)?.[1]
      if (!sums.done || !next || !expected) throw new WorkError('failed', '덮어쓰지 못했어요. 파일은 그대로예요')
      const handle = await session.createTemp(backup)
      if (Buffer.isBuffer(handle)) await session.closeHandle(handle)
      // 원래 파일에 쓰기 시작한 뒤에는 끝까지 한다. 그 앞에서는 멈춘다
      halt(signal)
      const script = overwriteScript({ temp: `./${item}`, target: dest, backup: `./${spare}`, within: temp, expected, next }, marks, uid === undefined ? undefined : { uid })
      const ran = await hands.run(script, { signal: new AbortController().signal, timeoutMs: removeMs })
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

  async function pasteWith(serverId: string, hands: Hands, shownSource: string, shownFolder: string, mode: PasteMode, typed: string | undefined, signal: AbortSignal, uid?: number): Promise<string> {
    const { session } = hands
    halt(signal)
    const shown = joinPath(shownFolder, baseName(shownSource))
    // root의 일은 링크를 푼 진짜 경로로, 돌려주는 것은 사용자가 보던 경로
    const source = uid === undefined ? shownSource : await rootPath(hands, uid, shownSource)
    const folder = uid === undefined ? shownFolder : parentOf(await rootPath(hands, uid, shown))
    const from = await need(session, source)
    const realSource = await realOf(session, source)
    const into = await session.realpath(folder)
    if (from.kind === 'dir' && typeof into === 'string' && inside(into, realSource)) throw intoItself()
    let name = baseName(source)
    if (mode === 'overwrite') {
      // 덮어쓰기의 글은 연 파일의 경로를 글자로 견준다. 링크를 푼 경로로 쓴다
      const dest = await realOf(session, joinPath(folder, name))
      if ([joinPath(folder, name), dest, shown].some((path) => busy(serverId, path))) throw busyNow()
      const to = await need(session, dest)
      if (from.kind !== 'file' || to.kind !== 'file') throw new WorkError('folder-over', '폴더는 덮어쓰지 않아요')
      if (typeof into === 'string' && joinPath(into, name) === realSource) throw new WorkError('same-file', '같은 파일이라 덮어쓰지 않았어요')
      await overwrite(hands, source, dest, signal, uid)
      return joinPath(shownFolder, name)
    }
    const there = await namesIn(session, folder, limits)
    if (mode === 'rename' && typed !== undefined) {
      // 사용자가 적은 이름은 번호를 붙여 바꾸지 않는다. 있으면 실패한다
      const checked = checkFileName(typed)
      if (!checked.ok) throw new WorkError('invalid-name', checked.message)
      name = checked.name
      if (there.keys.has(sameNameKey(name))) throw exists()
    } else if (mode === 'rename') name = freeName(name, there.keys, from.kind === 'dir')
    else if (there.keys.has(sameNameKey(name))) throw exists()
    const temp = joinPath(folder, tempName())
    const item = tempName()
    await hands.copy(source, temp, item, signal)
    const path = joinPath(folder, name)
    // 이름을 붙이기 바로 앞
    if (signal.aborted) {
      await discard(hands, temp)
      throw stoppedCopy()
    }
    try {
      // 있으면 실패한다. 반쯤 된 것이 제 이름으로 보이는 일이 없다
      await renameNew(session, joinPath(temp, item), path)
    } catch (error) {
      const taken = statusOf(error) === SFTP_STATUS.failure && (await lstat(session, path))
      await discard(hands, temp)
      throw taken ? exists() : error
    }
    await session.rmdir(temp).catch(() => {})
    return joinPath(shownFolder, name)
  }

  async function paste(serverId: string, source: string, folder: string, mode: PasteMode, asAdmin = false, name?: string): Promise<Result<string>> {
    // 부른 바로 뒤의 취소도 듣고, 끄기 전에 묻는 수도 처음부터 센다
    const stopper = new AbortController()
    const running = copying.get(serverId) ?? new Set()
    copying.set(serverId, running.add(stopper))
    const done = await run(serverId, (session, connection, server) =>
      elevated(asAdmin, { session, connection, server }, folder, async (hands, uid) => {
        if (uid !== undefined) admin.confirm(serverId, folder)
        try {
          return await pasteWith(serverId, hands, source, folder, mode, name, stopper.signal, uid)
        } catch (error) {
          if (!(error instanceof WorkError && error.kind === 'failed')) throw error
          // cp의 실패는 까닭을 모른다. 꽉 찼는지, 권한 때문인지(그러면 관리자 길로) 본다
          const marks = newMarks()
          const over = mode === 'overwrite' ? joinPath(folder, baseName(source)) : undefined
          const seen = await said(hands, readableScript(source, folder, over, marks, uid !== undefined), marks, countMs).catch(() => undefined)
          if (uid === undefined && /^blocked$/m.test(seen?.out ?? '')) throw new WorkError('permission', '권한이 없어요')
          if (/^full$/m.test(seen?.out ?? '')) throw new WorkError('failed', '디스크에 남은 자리가 없어서 복사하지 못했어요')
          throw error
        }
      })
    )
    // need-admin도 센다. 사용자가 골라야 이어지는 것이라 끄지 않고 알린다
    if (!done.ok && done.code !== 'cancelled') failedWork('copy', serverId, done.message)
    running.delete(stopper)
    if (!running.size) copying.delete(serverId)
    return done
  }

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
      for (const stopper of copying.get(serverId) ?? []) stopper.abort()
    },
    /** 도는 복사의 수. 끄기 전에 묻는다 */
    copies: (): number => [...copying.values()].reduce((sum, running) => sum + running.size, 0),
    /** 도는 삭제의 수 */
    removes: (): number => removingNow,
    failed: () => ({ ...failed })
  }
}

export type FileWork = ReturnType<typeof createFileWork>

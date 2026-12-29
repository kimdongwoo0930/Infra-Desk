// 파일 하나를 저장한다. 원래 파일은 임시 파일이 온전히 올라간 뒤에, 서버 안에서만 바뀐다.
//  1. 쓸 수 있는지 본다  2. 나만 읽는 임시 파일로 올린다  3. 서버의 한 명령으로 견주고 옮겨 담는다
// 1·2에서 그만두거나 3이 손대기 전에 그만두면 원래 파일은 그대로고 임시 파일을 지운다.
// 쓰다가 실패했거나 답을 못 받으면 임시 파일을 남기고 어디 있는지 알린다. 내용은 로그에도 오류 글에도 담지 않는다
import { randomBytes } from 'node:crypto'
import type { CommandResult, Script } from '../../commands/run'
import { guardScript, overwriteScript, SAVE_EXIT, type AsRoot } from '../../commands/files/common/save'
import { fileCopyMaxMs, fileWriteParallel } from '../../config/serverFiles'
import { isServerPath, joinPath } from '../../../shared/rules/path'
import { cksumInPieces } from './cksum'
import { attrsOf, FileError, whole } from './list'
import { BOM, decode, readCurrent, regular, type Attrs, type ReadLimits } from './read'
import { renameNew } from './rename'
import { SFTP_STATUS, SftpError, type Session } from './session'
import { SudoError } from '../admin/sudo'

/** 마지막으로 본 서버의 모습. 그것과 다르면 덮어쓰기 전에 묻는다 */
export interface Snapshot {
  size: number
  modifiedAt: number
  mode: number
  /** 내용을 끝까지 봤을 때만. 없으면 덮어쓸 수 없다 */
  cksum?: string
  /** 파일이 없는 것을 봤다. 저장하면 새로 만든다 */
  gone?: true
}

export type SaveFailure =
  | 'permission'
  | 'not-file'
  | 'no-temp'
  | 'exposed'
  | 'upload'
  | 'no-cksum'
  | 'no-command'
  /** 쓰지 못했지만 원래 파일은 그대로다(사본을 못 만듦, 되돌림) */
  | 'untouched'
  | 'no-create'
  /** 되돌리지도 못해 원래 파일이 일부만 남았다 */
  | 'broken'
  | 'unsafe-folder'
  /** 앞의 저장이 서버에서 아직 돈다. 손대지 않았다 */
  | 'busy'
  | 'disconnected'
  | 'unknown'

export class SaveError extends Error {
  readonly kind: SaveFailure
  /** 'unknown', 'broken'일 때 새 내용이 있는 곳 */
  readonly temp?: string
  /** 원래 내용을 옮겨 둔 곳. 'unknown'이면 있을 수도 있다 */
  readonly backup?: string
  /** 'unknown'일 때 글이 pid를 적은 곳 */
  readonly run?: string
  constructor(kind: SaveFailure, temp?: string, backup?: string, run?: string) {
    super(kind)
    this.kind = kind
    this.temp = temp
    this.backup = backup
    this.run = run
  }
}

export type Saved =
  | { kind: 'saved'; snapshot: Snapshot; uid?: number }
  | { kind: 'conflict'; snapshot: Snapshot; current: { text: string } | { why: 'not-text' | 'too-big' } }
  | { kind: 'gone'; snapshot: Snapshot }

export interface SaveJob {
  session: Session
  /** 3번의 명령을 돌린다. 파일 연결과 같은 연결이다 */
  run(script: Script, limits: { signal: AbortSignal; timeoutMs: number }): Promise<CommandResult>
  /** 관리자 권한으로 저장한다. session과 run이 root의 것이다 */
  root?: AsRoot
  /** 연 때의 실제 경로. 링크를 다시 풀지 않는다 */
  path: string
  /** BOM까지 담은 새 내용 */
  bytes: Buffer
  seen: Snapshot
  limits: ReadLimits
  signal: AbortSignal
  /** 3번의 명령을 기다리는 시간 */
  copyMs?: number
  /** 만든 임시 파일과 지운 임시 파일. 끊겨서 못 지운 것은 받는 쪽이 다음 연결에서 지운다. keep은 지우면 안 되는 것 */
  temps: { made(path: string): void; gone(path: string): void; keep(path: string): void }
}

/** 우리가 만든 이름 모양만 지운다 */
export const isTempPath = (path: string): boolean => /\/\.?infradesk-[0-9a-f]{24}$/.test(path)

const statusOf = (error: unknown): number | undefined => (error instanceof SftpError ? error.status : undefined)

export async function removeTemp(session: Session, path: string): Promise<boolean> {
  if (!isTempPath(path)) return true
  try {
    await session.unlink(path)
    return true
  } catch (error) {
    return statusOf(error) === SFTP_STATUS.noSuchFile
  }
}

/** 없으면 undefined */
export async function look(session: Session, path: string): Promise<Attrs | undefined> {
  try {
    return regular(await session.stat(path))
  } catch (error) {
    if (statusOf(error) === SFTP_STATUS.noSuchFile) return undefined
    throw error
  }
}

async function writable(session: Session, path: string): Promise<void> {
  const handle = await session.openWritable(path)
  if (Buffer.isBuffer(handle)) await session.closeHandle(handle)
}

const modeOf = (raw: unknown): number => whole(attrsOf(raw)['mode'], 0xffff)

/** 누구나 쓰는데 sticky가 없는 /tmp에서는 남이 임시 파일을 바꿔 놓을 수 있다 */
async function safeTmp(session: Session): Promise<boolean> {
  try {
    const mode = modeOf(await session.stat('/tmp'))
    return (mode & 0o002) === 0 || (mode & 0o1000) !== 0
  } catch (error) {
    if (statusOf(error) === undefined) throw error
    return false
  }
}

/** 임시 파일을 만든다. /tmp가 안 되면 로그인 폴더에. 이름에 원래 파일 이름을 넣지 않는다 */
async function createTemp({ session, temps, root }: SaveJob): Promise<{ path: string; handle: Buffer }> {
  const name = `infradesk-${randomBytes(12).toString('hex')}`
  const places = [
    async () => ((await safeTmp(session)) ? `/tmp/${name}` : undefined),
    // root의 임시 파일은 /tmp에만. 사용자의 로그인 폴더에서는 바꿔 놓을 수 있다
    async () => {
      if (root) return undefined
      const home = await session.realpath('.')
      return isServerPath(home) ? joinPath(home, `.${name}`) : undefined
    }
  ]
  for (const place of places) {
    const path = await place()
    if (!path) continue
    // 만들었다는 답이 오기 전에 끊겨도 지울 수 있게 먼저 적는다
    temps.made(path)
    try {
      const handle = await session.createTemp(path)
      if (!Buffer.isBuffer(handle)) throw new SftpError()
      return { path, handle }
    } catch (error) {
      // 서버가 안 된다고 답했으면 만들어지지 않았다
      if (statusOf(error) === undefined) throw error
      temps.gone(path)
    }
  }
  throw new SaveError('no-temp')
}

/**
 * 스크립트가 쓸 빈 자리(사본, 새 파일의 임시 자리)를 우리가 먼저 만든다. 이미 있으면 실패하고 0600이다.
 * 만들지 못하면 false (서버가 안 된다고 답한 것)
 */
async function reserve({ session, temps }: SaveJob, path: string): Promise<boolean> {
  temps.made(path)
  try {
    const handle = await session.createTemp(path)
    if (!Buffer.isBuffer(handle)) throw new SftpError()
    try {
      await makePrivate(session, handle)
    } finally {
      await session.closeHandle(handle).catch(() => {})
    }
    return true
  } catch (error) {
    if (statusOf(error) === undefined) throw error
    temps.gone(path)
    if (statusOf(error) === SFTP_STATUS.permissionDenied) return false
    throw error
  }
}

/** 내용을 쓰기 전에 남이 읽을 수 없는지 본다. 서버가 권한을 강제하면 한 번 고쳐 본다 */
async function makePrivate(session: Session, handle: Buffer): Promise<void> {
  const open = async (): Promise<boolean> => (modeOf(await session.fstat(handle)) & 0o077) !== 0
  if (!(await open())) return
  await session.fchmod(handle, 0o600).catch((error: unknown) => {
    if (statusOf(error) === undefined) throw error
  })
  if (await open()) throw new SaveError('exposed')
}

async function upload({ session, bytes, limits, signal }: SaveJob, handle: Buffer): Promise<void> {
  const until = performance.now() + limits.ms
  let next = 0
  let failed = false
  const worker = async (): Promise<void> => {
    while (next < bytes.length && !failed) {
      if (signal.aborted) throw new FileError('cancelled')
      const at = next
      const length = Math.min(limits.chunk, bytes.length - at)
      next = at + length
      await session.write(handle, bytes, at, length, at, until)
    }
  }
  const done = await Promise.allSettled(
    Array.from({ length: fileWriteParallel }, () =>
      worker().catch((error: unknown) => {
        failed = true
        throw error
      })
    )
  )
  const rejected = done.find((result) => result.status === 'rejected')
  if (rejected) throw rejected.reason
}

/** 서버의 지금 내용. 저장하려던 것과 같으면 저장된 것이고, 아니면 다툼 */
async function compare({ session, path, bytes, limits, signal }: SaveJob): Promise<Extract<Saved, { kind: 'saved' | 'conflict' }>> {
  const current = await readCurrent(session, path, limits, signal)
  const { attrs } = current
  const snapshot: Snapshot = {
    size: current.bytes?.length ?? attrs.size,
    modifiedAt: attrs.modifiedAt,
    mode: attrs.mode,
    ...(current.bytes && { cksum: await cksumInPieces(current.bytes) })
  }
  if (!current.bytes) return { kind: 'conflict', snapshot, current: { why: 'too-big' } }
  if (current.bytes.equals(bytes)) return { kind: 'saved', snapshot, uid: attrs.uid }
  try {
    const bom = current.bytes.subarray(0, 3).equals(BOM)
    return { kind: 'conflict', snapshot, current: { text: decode(bom ? current.bytes.subarray(3) : current.bytes) } }
  } catch {
    return { kind: 'conflict', snapshot, current: { why: 'not-text' } }
  }
}

const UNTOUCHED: readonly number[] = [
  SAVE_EXIT.noTemp,
  SAVE_EXIT.target,
  SAVE_EXIT.changed,
  SAVE_EXIT.noCksum,
  SAVE_EXIT.noBackup,
  SAVE_EXIT.restored,
  SAVE_EXIT.unsafeFolder
]

/** root로 만들 때. 위의 폴더를 남이 바꿀 수 있으면 만들지 않는다 */
async function guard({ path, signal, root, run, copyMs }: SaveJob): Promise<void> {
  if (!root) return
  const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
  const ran = await run(guardScript(path, marks, root), { signal, timeoutMs: copyMs ?? fileCopyMaxMs })
  if (ran.ok && ran.exit === SAVE_EXIT.unsafeFolder) throw new SaveError('unsafe-folder')
  if (!ran.ok || !ran.stdout.includes(`${marks.done}\n`)) throw new SaveError('no-command')
}

/**
 * 없어진 파일을 다시 만든다. 같은 폴더의 임시 이름을 SFTP로 새로 만들어(이미 있으면 실패) 그 핸들로만 쓰고 권한을 바꾼 뒤,
 * 보통의 이름 바꾸기(있으면 실패)로 제 이름을 준다. 이름으로 다시 여는 일이 없어 남이 링크로 바꿔도 다른 파일에 쓰지 않는다
 */
async function recreate(job: SaveJob): Promise<Saved> {
  const { session, path, bytes, seen, signal, temps } = job
  await guard(job)
  const stage = joinPath(path.slice(0, path.lastIndexOf('/')) || '/', `.infradesk-${randomBytes(12).toString('hex')}`)
  temps.made(stage)
  let named = false
  try {
    let handle: unknown
    try {
      handle = await session.createTemp(stage)
    } catch (error) {
      if (statusOf(error) === undefined) throw error
      temps.gone(stage)
      throw new SaveError('no-create')
    }
    if (!Buffer.isBuffer(handle)) throw new SftpError()
    try {
      await makePrivate(session, handle)
      await upload(job, handle)
      await session.fchmod(handle, seen.mode & 0o777)
      if (regular(await session.fstat(handle)).size !== bytes.length) throw new SaveError('upload')
    } finally {
      await session.closeHandle(handle).catch(() => {})
    }
    if (signal.aborted) throw new FileError('cancelled')
    await guard(job)
    named = true
    temps.keep(stage)
    try {
      await renameNew(session, stage, path)
    } catch (error) {
      // 답이 없으면 붙었는지 모른다
      if (statusOf(error) === undefined) throw new SaveError('unknown', stage)
      named = false
      temps.made(stage)
      // 그사이 생겼으면 묻는다
      if (await look(session, path)) return await compare(job)
      throw new SaveError('no-create')
    }
    const after = await look(session, path).catch(() => undefined)
    return { kind: 'saved', uid: after?.uid, snapshot: { size: bytes.length, modifiedAt: after?.modifiedAt ?? 0, mode: after?.mode ?? seen.mode, cksum: await cksumInPieces(bytes) } }
  } finally {
    if (!named && (await removeTemp(session, stage))) temps.gone(stage)
  }
}

export async function saveFile(job: SaveJob): Promise<Saved> {
  const { session, path, bytes, seen, signal, temps, root } = job
  const gone = (): Saved => ({ kind: 'gone', snapshot: { size: 0, modifiedAt: 0, mode: seen.mode, gone: true } })
  /** 지워도 되는 임시 파일 */
  let spare: string[] = []
  try {
    // 1
    const before = await look(session, path)
    if (!before && !seen.gone) return gone()
    // 새로 만들려는데 그사이 생겼다
    if (before && seen.gone) return await compare(job)
    if (before) await writable(session, path)
    if (seen.gone) return await recreate(job)
    // 2
    const made = await createTemp(job)
    spare = [made.path]
    try {
      await makePrivate(session, made.handle)
      await upload(job, made.handle)
      if (regular(await session.fstat(made.handle)).size !== bytes.length) throw new SaveError('upload')
    } finally {
      await session.closeHandle(made.handle).catch(() => {})
    }
    if (signal.aborted) throw new FileError('cancelled')
    // 3. 여기서부터는 결과를 알기 전까지 임시 파일이 하나뿐인 온전한 사본일 수 있다
    if (seen.cksum === undefined) return await compare(job)
    const marks = { start: `infradesk-start-${randomBytes(12).toString('hex')}`, done: `infradesk-done-${randomBytes(12).toString('hex')}` }
    const written = await cksumInPieces(bytes)
    // 임시 파일 옆에 사본을 둘 곳과 pid를 적을 곳을. 왕복이 늘지 않게 같이 만든다
    const beside = (): string => made.path.replace(/[0-9a-f]{24}$/, randomBytes(12).toString('hex'))
    const side = beside()
    const pid = beside()
    spare.push(side, pid)
    const reserved = await Promise.allSettled([reserve(job, side), reserve(job, pid)])
    for (const one of reserved) if (one.status === 'rejected') throw one.reason
    if (reserved.some((one) => one.status === 'fulfilled' && !one.value)) throw new SaveError('untouched')
    const script = overwriteScript({ temp: made.path, target: path, backup: side, expected: seen.cksum, next: written, run: pid }, marks, root)
    const sent = spare
    for (const file of sent) temps.keep(file)
    spare = []
    const ran = await job.run(script, { signal, timeoutMs: job.copyMs ?? fileCopyMaxMs }).catch((error: unknown) => {
      // sudo가 시작하지 못했으면 원래 파일에 손댄 것이 없다
      if (error instanceof SudoError) spare = sent
      throw error
    })
    // 명령을 받지 않았거나 스크립트가 시작하지 않고 끝났으면 원래 파일에 손댄 것이 없다(답 없이 끊긴 것은 모른다)
    const notRun = ran.ok ? ran.exit !== null && !ran.stdout.includes(`${marks.start}\n`) : ran.code === 'refused'
    if (notRun) {
      spare = sent
      throw new SaveError(session.dead ? 'disconnected' : 'no-command')
    }
    const exit = ran.ok ? ran.exit : null
    if (ran.ok && exit === 0 && ran.stdout.includes(`${marks.done} ${written}\n`)) {
      // 쓴 것은 스크립트의 cksum으로 확인됐고 임시 파일도 지워졌다. 뒤의 것을 못 보면 고친 때를 모르는 것뿐이다
      const after = await look(session, path).catch(() => undefined)
      const seenNow = after?.size === bytes.length ? after : undefined
      return { kind: 'saved', uid: seenNow?.uid, snapshot: { size: bytes.length, modifiedAt: seenNow?.modifiedAt ?? 0, mode: seenNow?.mode ?? seen.mode, cksum: written } }
    }
    if (exit === SAVE_EXIT.broken) {
      spare = [pid]
      throw new SaveError('broken', made.path, side)
    }
    // 원래 파일이 그대로인 것
    if (exit !== null && UNTOUCHED.includes(exit)) {
      spare = sent
      if (exit === SAVE_EXIT.unsafeFolder) throw new SaveError('unsafe-folder')
      if (exit === SAVE_EXIT.noBackup || exit === SAVE_EXIT.restored) throw new SaveError('untouched')
      if (exit === SAVE_EXIT.noTemp) throw new SaveError('upload')
      if (exit === SAVE_EXIT.noCksum) throw new SaveError('no-cksum')
      // 링크나 폴더로 바뀌었으면 그렇게, 없어졌으면 물어본다
      if (exit === SAVE_EXIT.target) {
        if (!(await look(session, path))) return gone()
        throw new SaveError('not-file')
      }
      return await compare(job)
    }
    throw new SaveError('unknown', made.path, side, pid)
  } catch (error) {
    if (error instanceof SaveError || error instanceof SudoError) throw error
    if (statusOf(error) === SFTP_STATUS.permissionDenied) throw new SaveError('permission')
    if (error instanceof FileError && error.kind === 'not-file') throw new SaveError('not-file')
    if (error instanceof FileError && error.kind === 'permission') throw new SaveError('permission')
    throw new SaveError(session.dead ? 'disconnected' : 'upload')
  } finally {
    for (const file of spare) {
      temps.made(file)
      if (await removeTemp(session, file)) temps.gone(file)
    }
  }
}

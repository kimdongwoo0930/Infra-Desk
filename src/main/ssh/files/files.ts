// 서버의 파일. 화면에는 정한 실패 종류와 우리 글만 보낸다(서버의 오류 글은 보내지 않는다).
// 읽기는 명령 기록에 남기지 않는다. Electron을 가져오지 않는다
import type { FileList, FileState, OpenedFile, SaveOutcome, SudoAsks } from '../../../shared/models/files'
import type { Server } from '../../../shared/models/server'
import type { Result } from '../../../shared/models/result'
import { NOISY_SHELL } from '../../../shared/rules/fileMessage'
import { setTimeout as delay } from 'node:timers/promises'
import { fail } from '../../../shared/rules/serverRules'
import { isCleanPath } from '../../../shared/rules/path'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { replaceWaitMaxMs, replaceWaitPollMs } from '../../config/transfer'
import { fileSnapshotsMax, settleEveryMs, settleRetries, sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import { runScript } from '../../commands/run'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import type { DataService } from '../../store/dataService'
import { createAdmin, type Admin, type AdminWork } from '../admin/admin'
import { adminRoute } from '../admin/route'
import { createFileWork } from './work'
import { boundTo, sameBound, stillBound, type Bound } from './bound'
import { createFileLinks, type FileLinksOptions } from './links'
import { SudoError } from '../admin/sudo'
import { FileError, listFolder, loginFolder, type FileFailure, type ListLimits } from './list'
import { cksumInPieces } from './cksum'
import { stillRunning, type Asker, type Writing } from './earlier'
import { look, removeTemp, saveFile, SaveError, type SaveFailure, type Snapshot } from './save'
import { BOM, readCurrent, readFile, readLimits, type ReadLimits } from './read'
import type { Session } from './session'

const MESSAGES: Record<FileFailure, string> = {
  permission: '권한이 없어서 볼 수 없어요',
  'not-found': '없는 폴더예요',
  'not-dir': '폴더가 아니에요',
  'not-file': '열 수 없는 종류의 파일이에요',
  'not-text': '글자 파일이 아니라서 열 수 없어요',
  'not-utf8': 'UTF-8 글자가 아니라서 열 수 없어요',
  'too-slow': '너무 오래 걸려서 그만뒀어요',
  /** 폴더에는 끊김을 따로 말하지 않는다(ask가 failed로 바꾼다) */
  disconnected: '폴더를 읽지 못했어요',
  cancelled: '읽기를 그만뒀어요',
  'no-sftp': '이 서버는 SFTP를 지원하지 않아요',
  noisy: NOISY_SHELL.message,
  failed: '폴더를 읽지 못했어요',
  'need-admin': '권한이 필요해요',
  'mac-protected': '맥이 이 폴더를 보호하고 있어요',
  'admin-denied': '관리자 권한으로도 열 수 없어요',
  'no-admin': '이 서버에서는 관리자 권한으로 열 수 없어요',
  'sudo-unusable': '이 서버의 sudo는 앱에서 쓸 수 없어요',
  'wrong-password': '비밀번호가 틀렸거나 sudo를 쓸 수 없는 계정이에요'
}

/** 파일을 열 때는 말이 다르다 */
const FILE_MESSAGES: Record<FileFailure, string> = {
  ...MESSAGES,
  permission: '권한이 없어서 열 수 없어요',
  'mac-protected': '맥이 이 파일을 보호하고 있어요',
  'not-found': '없는 파일이에요',
  disconnected: '연결이 끊겨서 읽지 못했어요',
  failed: '파일을 읽지 못했어요'
}

const SAVE_MESSAGES: Record<Exclude<SaveFailure, 'unknown' | 'broken'>, string> = {
  permission: '권한이 없어서 저장할 수 없어요',
  'not-file': '다른 것으로 바뀌어서 저장하지 않았어요. 파일을 다시 열어 주세요',
  'no-temp': '임시 파일을 만들 수 없어서 저장하지 못했어요',
  exposed: '임시 파일을 남이 읽지 못하게 할 수 없어서 저장하지 않았어요',
  upload: '저장하지 못했어요. 서버의 파일은 그대로예요',
  'no-cksum': '이 서버에서는 저장할 수 없어요',
  'no-command': '이 서버에서는 저장할 수 없어요',
  untouched: '저장하지 못했어요. 서버의 파일은 그대로예요. 디스크가 꽉 찼을 수 있어요',
  'no-create': '이 폴더에 쓸 권한이 없어요',
  'unsafe-folder': '남이 바꿀 수 있는 폴더라서 관리자 권한으로 저장하지 않았어요',
  disconnected: '연결이 끊겨서 저장하지 못했어요. 서버의 파일은 그대로예요',
  busy: '앞의 저장이 서버에서 아직 끝나지 않았어요. 잠시 뒤에 다시 저장해 주세요'
}

export interface ServerFilesOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  /** 저장의 명령을 적는 곳 */
  log: Recorder
  /** 전송과 같이 쓰는 것. 없으면 아래의 sudo로 만든다 */
  admin?: Admin
  /** sudo의 이름이나 절대 경로. 시험은 늘 가짜의 절대 경로를 준다(이 컴퓨터의 sudo가 불리면 안 된다) */
  sudo?: string
  /** 아래 셋은 시험에서 작은 값을 쓴다 */
  adminIdleMs?: number
  adminMaxMs?: number
  adminChannelIdleMs?: number
  sudoWaitMs?: number
  idleMs?: () => number
  openMs?: number
  requestMs?: number
  probeMs?: number
  limits?: ListLimits
  /** 시험에서 작은 값을 쓴다 */
  copyMs?: number
  /** 시험에서 작은 값을 쓴다: 지울 것을 살펴보고 세는 시간 */
  countMs?: number
  /** 시험에서 작은 값을 쓴다: 복사를 멈춘 뒤 기다리는 시간 */
  stopMs?: number
  uidMs?: number
  /** 시험에서 작은 값을 쓴다 */
  settleEveryMs?: number
  /** 시험에서 작은 값을 쓴다 */
  readLimits?: Partial<ReadLimits>
  /** 앞의 저장이나 덮어쓰기를 기다리는 간격과 시간 */
  saveWait?: { pollMs: number; maxMs: number }
  /** 업로드가 그 파일을 덮는 중이거나 끝을 모르는지 */
  uploading?: (server: Server, asker: Asker, target: string) => Promise<boolean>
}

/** 읽어서 화면에 보낸 파일 하나 */
interface Held {
  ticket: number
  bound: Bound
  bom: boolean
  /** 통째로 읽은 것만 저장할 수 있다 */
  whole: boolean
  /** 연 때의 실제 경로. 저장은 여기에 한다 */
  real: string
  /** 관리자 권한으로 읽었다 */
  admin?: true
  snapshot: Snapshot
  /** 다툼이나 없어짐을 알리며 준 번호. 화면이 본 그 모습에만 듣고 한 번만 쓴다 */
  offer?: { ticket: number; snapshot: Snapshot }
}

/** 끝을 모르고 끝난 저장. temp에 새 내용이 있다. admin의 것은 관리자 통로로만 지운다 */
interface Unsure extends Writing {
  /** 덮던 파일의 실제 경로 */
  real: string
  cksum: string
  bound: Bound
}

export function createServerFiles({ data, log, sudo = '', adminIdleMs: rememberMs, adminMaxMs: longestMs, adminChannelIdleMs: channelMs, sudoWaitMs: waitMs, admin: given, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, probeMs = wakeProbeMs, limits, copyMs, countMs, stopMs, uidMs, settleEveryMs: settleMs = settleEveryMs, readLimits: smaller, saveWait = { pollMs: replaceWaitPollMs, maxMs: replaceWaitMaxMs }, uploading }: ServerFilesOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })

  const admin = given ?? createAdmin({ sudo, log, idleMs: rememberMs, maxMs: longestMs, channelIdleMs: channelMs, waitMs, requestMs })

  /** 아래 셋은 서버 id와 경로마다 하나 */
  const held = new Map<string, Held>()
  const reading = new Map<string, { cancel: AbortController; progress?: { got: number; total: number } }>()
  const saving = new Map<string, AbortController>()
  const unsure = new Map<string, Unsure[]>()
  /** 지금 저장하는 파일. 서버 id와 실제 경로. 링크로 연 탭과 원래의 탭은 같은 파일이다 */
  const going = new Set<string>()
  /** 화면 잠금·잠자기의 횟수. 비밀번호를 확인하는 사이에 늘었으면 그 때문에 못 보낸 것이다 */
  let locks = 0
  /** 서버마다 지금 확인하는 비밀번호. 창을 닫으면 지운다 */
  const unlocking = new Map<string, symbol>()
  /** 서버마다 아직 못 지운 임시 파일. 앱이 켜져 있는 동안 기억했다가 다음 연결에서 지운다 */
  const leftover = new Map<string, Set<string>>()
  /** 그 가운데 관리자 권한으로 만든 것 */
  const rootLeftover = new Map<string, Set<string>>()
  const openedKey = (serverId: string, path: string): string => `${serverId}\0${path}`
  let tickets = 0

  function hold(key: string, value: Omit<Held, 'ticket'>): number {
    const ticket = ++tickets
    held.delete(key)
    held.set(key, { ...value, ticket })
    while (held.size > fileSnapshotsMax) held.delete(held.keys().next().value!)
    return ticket
  }

  function forget(key: string): void {
    reading.get(key)?.cancel.abort()
    reading.delete(key)
    held.delete(key)
  }

  /** 끊겨서 남은 임시 파일을 지운다. 올리는 중인 것이 있는 서버는 다음에. own은 부른 저장 자신이라 세지 않는다 */
  async function sweep(serverId: string, session: Session, from = leftover, own?: string): Promise<void> {
    const paths = from.get(serverId)
    if (!paths?.size || [...saving.keys()].some((key) => key !== own && key.startsWith(`${serverId}\0`))) return
    for (const path of [...paths]) if (await removeTemp(session, path)) paths.delete(path)
  }

  /**
   * 관리자 통로에서 work를 돌린다. 남은 root의 임시 파일이 있으면 먼저 지운다(저절로 sudo를 부르지는 않는다).
   * reading: 읽기만 하면 그사이 잠갔을 때 그만두고, 바꾸는 일은 끝까지 한다
   */
  const asRoot = <T>(server: Server, connection: VerifiedConnection, work: (root: AdminWork) => Promise<T>, { reading, passive = false, own }: { reading: boolean; passive?: boolean; own?: string }): Promise<T> =>
    admin.use(
      server,
      connection,
      async (root) => {
        await sweep(server.id, root.session, rootLeftover, own)
        return work(root)
      },
      { passive, reading }
    )

  const sudoFailure = (error: SudoError): FileError => new FileError(error.kind === 'unusable' ? 'sudo-unusable' : error.kind === 'failed' ? 'failed' : 'need-admin')

  /** 읽기만 하는 일. 그냥 해 보고, 권한이 없을 때만 관리자 권한으로. 비밀번호가 필요하면 묻지 않고 need-admin */
  async function either<T>(server: Server, session: Session, connection: VerifiedConnection, path: string, work: (session: Session) => Promise<T>): Promise<{ value: T; admin: boolean }> {
    try {
      return { value: await work(session), admin: false }
    } catch (error) {
      if (!(error instanceof FileError && error.kind === 'permission')) throw error
      const probe = await adminRoute(admin, server, session, connection, path)
      if (probe.sudo !== 'nopass' && !admin.ready(server, connection)) throw new FileError('need-admin')
      try {
        return { value: await asRoot(server, connection, (root) => work(root.session), { reading: true }), admin: true }
      } catch (failed) {
        if (failed instanceof SudoError) throw sudoFailure(failed)
        if (failed instanceof FileError && failed.kind === 'permission') throw new FileError(probe.mac ? 'mac-protected' : 'admin-denied')
        throw failed
      }
    }
  }

  async function ask<T>(serverId: string, work: (session: Session, connection: VerifiedConnection) => Promise<T>, messages = MESSAGES): Promise<Result<T>> {
    const server = data.servers.get(serverId)
    if (!server) return fail('failed', messages.failed)
    try {
      const value = await links.use(server, async (session, connection) => {
        await sweep(serverId, session)
        return work(session, connection)
      })
      return { ok: true, value }
    } catch (error) {
      let kind = error instanceof FileError ? error.kind : 'failed'
      if (kind === 'disconnected' && messages === MESSAGES) kind = 'failed'
      return fail(kind, messages[kind])
    }
  }

  /** 다시 읽는 것이 실패하면 앞서 읽은 것은 그대로 저장할 수 있다 */
  async function read(serverId: string, path: string): Promise<Result<OpenedFile>> {
    const key = openedKey(serverId, path)
    reading.get(key)?.cancel.abort()
    const mine: { cancel: AbortController; progress?: { got: number; total: number } } = { cancel: new AbortController() }
    reading.set(key, mine)
    const max = data.settings.get().files.editMaxMB * 1024 * 1024
    const result = await ask(
      serverId,
      async (session, connection) => {
        if (mine.cancel.signal.aborted) throw new FileError('cancelled')
        const server = data.servers.get(serverId)
        if (!server) throw new FileError('failed')
        const { value, admin: root } = await either(server, session, connection, path, async (using) => {
          // 링크면 가리키는 파일을 지금 정해서 읽고, 저장도 거기에 한다. 모르면 받은 경로 그대로
          const target = await using.realpath(path).catch(() => undefined)
          const real = isCleanPath(target) ? target : path
          return { real, ...(await readFile(using, real, { ...readLimits(max), ...smaller }, mine.cancel.signal, (got, total) => (mine.progress = { got, total }))) }
        })
        const { real, file, snapshot } = value
        if (mine.cancel.signal.aborted) throw new FileError('cancelled')
        const ticket = hold(key, { bound: boundTo(server), bom: file.bom, whole: file.content.kind === 'whole', real, snapshot, ...(root && { admin: true as const }) })
        return { ticket, ...file, ...(real !== path && { realPath: real }), ...(root && { admin: true as const }) }
      },
      FILE_MESSAGES
    )
    if (reading.get(key) === mine) reading.delete(key)
    return mine.cancel.signal.aborted ? fail('cancelled', FILE_MESSAGES.cancelled) : result
  }

  const temporaries = (serverId: string, from = leftover): Set<string> => {
    const temps = from.get(serverId) ?? new Set<string>()
    from.set(serverId, temps)
    return temps
  }

  /** 그 서버에서 real을 덮던, 끝을 모르는 저장 */
  const earlierOf = (serverId: string, real: string): Unsure[] => [...unsure].flatMap(([key, list]) => (key.startsWith(`${serverId}\0`) ? list.filter((entry) => entry.real === real) : []))

  /** 앞의 저장과 업로드의 덮어쓰기가 끝날 때까지 기다린다. 끝내 아니면 false */
  async function quiet(server: Server, real: string, asker: Asker, signal: AbortSignal, { pollMs, maxMs }: { pollMs: number; maxMs: number }): Promise<boolean> {
    const until = performance.now() + maxMs
    for (;;) {
      let running = false
      for (const entry of earlierOf(server.id, real)) if (await stillRunning(entry, asker, signal)) running = true
      if (uploading && (await uploading(server, asker, real))) running = true
      if (!running) return true
      if (signal.aborted || performance.now() >= until) return false
      await delay(pollMs, undefined, { signal }).catch(() => {})
    }
  }

  /** 앞에 저장하려던 내용 그대로면 내 저장이다. 그것을 본 것으로 친다 */
  async function ownContent(session: Session, real: string, earlier: Unsure[], seen: Snapshot, limits: ReadLimits): Promise<Snapshot> {
    const bytes = await readCurrent(session, real, limits, new AbortController().signal).then((read) => read.bytes, () => undefined)
    const sum = bytes && (await cksumInPieces(bytes))
    return bytes && sum && earlier.some((entry) => entry.cksum === sum) ? { size: bytes.length, modifiedAt: seen.modifiedAt, mode: seen.mode, cksum: sum } : seen
  }

  /** 제대로 저장했으면 앞서 남겨 둔 사본은 필요 없다 */
  async function forgetUnsure(serverId: string, real: string, bound: Bound, session: Session): Promise<void> {
    for (const [key, list] of [...unsure]) {
      if (!key.startsWith(`${serverId}\0`)) continue
      for (const entry of list) {
        if (entry.real !== real || !sameBound(entry.bound, bound)) continue
        for (const path of [entry.temp, entry.backup, entry.run]) if (path && !(await removeTemp(session, path))) temporaries(serverId, entry.admin ? rootLeftover : leftover).add(path)
      }
      const rest = list.filter((entry) => entry.real !== real)
      if (rest.length) unsure.set(key, rest)
      else unsure.delete(key)
    }
  }

  const outcome = (saved: { snapshot: Snapshot; uid?: number }, ticket: number): SaveOutcome => ({
    kind: 'saved',
    ticket,
    size: saved.snapshot.size,
    mode: saved.snapshot.mode,
    ...(saved.uid !== undefined && { uid: saved.uid })
  })

  /** asAdmin: 사용자가 창에서 관리자 권한으로 저장하겠다고 했다 */
  async function save(serverId: string, path: string, ticket: number, text: string, asAdmin = false): Promise<Result<SaveOutcome>> {
    const key = openedKey(serverId, path)
    const server = data.servers.get(serverId)
    const known = held.get(key)
    const offered = known?.offer?.ticket === ticket ? known.offer : undefined
    if (!server || !known || !known.whole || (known.ticket !== ticket && !offered)) return fail('stale', '다시 읽은 뒤에 저장해 주세요')
    if (!stillBound(known.bound, server)) return fail('server-changed', '서버 정보가 바뀌어서 저장하지 않았어요')
    const file = openedKey(serverId, known.real)
    if (saving.has(key) || going.has(file)) return fail('busy', '저장 중이에요')
    // 짝 없는 서로게이트는 UTF-8로 옮기면 다른 글자가 된다
    if (/\p{Cs}/u.test(text)) return fail('bad-text', '저장할 수 없는 글자가 있어요')
    const maxMB = data.settings.get().files.editMaxMB
    const max = maxMB * 1024 * 1024
    const tooBig = fail('too-big', `${maxMB}MB까지 저장할 수 있어요`)
    if (text.length > max) return tooBig
    const body = Buffer.from(text, 'utf8')
    const bytes = known.bom ? Buffer.concat([BOM, body]) : body
    if (bytes.length > max) return tooBig

    if (known.admin && !asAdmin) return fail('need-admin', '관리자 권한이 필요해요')

    const cancel = new AbortController()
    saving.set(key, cancel)
    going.add(file)
    delete known.offer
    const temps = temporaries(serverId, asAdmin ? rootLeftover : leftover)
    const kept: string[] = []
    let started = false
    try {
      const saved = await links.use(server, async (session, connection) => {
        started = true
        const target = { connection, server: { id: server.id, name: server.name }, log }
        const write = async (using: Session, run: AdminWork['run'], root?: { uid?: number }) => {
        const earlier = earlierOf(serverId, known.real)
        if (!(await quiet(server, known.real, { run, root }, cancel.signal, saveWait))) throw new SaveError('busy')
        const seen = offered?.snapshot ?? known.snapshot
        const result = await saveFile({
          session: using,
          run,
          root,
          path: known.real,
          bytes,
          seen: earlier.length ? await ownContent(using, known.real, earlier, seen, { ...readLimits(max), ...smaller }) : seen,
          limits: { ...readLimits(max), ...smaller },
          signal: cancel.signal,
          copyMs,
          temps: {
            made: (temp) => void temps.add(temp),
            gone: (temp) => void temps.delete(temp),
            keep: (temp) => {
              kept.push(temp)
              temps.delete(temp)
            }
          }
        })
        if (result.kind === 'saved') await forgetUnsure(serverId, known.real, known.bound, using)
        return result
        }
        if (!asAdmin) {
          try {
            // 앞의 저장이 root의 것이면 root로만 물을 수 있다
            if (earlierOf(serverId, known.real).some((entry) => entry.admin && !entry.ended)) throw new SaveError('permission')
            return await write(session, (script, limits) => runScript(target, script, limits))
          } catch (error) {
            // 권한이 없으면 관리자 권한으로 저장할 수 있는지 본다
            if (!(error instanceof SaveError && error.kind === 'permission')) throw error
            await adminRoute(admin, server, session, connection, known.real, true)
            throw new FileError('need-admin')
          }
        }
        const probe = await adminRoute(admin, server, session, connection, known.real, true)
        return asRoot(
          server,
          connection,
          async (root) => {
            admin.confirm(serverId, known.real)
            return write(root.session, root.run, { uid: probe.uid })
          },
          { reading: false, own: key }
        )
      })
      // 저장하는 동안 탭을 닫았거나 다시 읽었으면 기억할 것이 없다
      const current = held.get(key) === known
      if (saved.kind === 'saved') return { ok: true, value: outcome(saved, current ? hold(key, { ...known, snapshot: saved.snapshot }) : ticket) }
      const offer = { ticket: ++tickets, snapshot: saved.snapshot }
      if (current) known.offer = offer
      if (saved.kind === 'gone') return { ok: true, value: { kind: 'gone', ticket: offer.ticket } }
      return { ok: true, value: { kind: 'conflict', ticket: offer.ticket, changedAt: saved.snapshot.modifiedAt, current: saved.current } }
    } catch (error) {
      if (error instanceof SaveError) {
        // 둘 다 남긴다. 저절로 지우지 않는다
        if (error.kind === 'broken') return fail('broken', `저장하다 실패해서 서버의 파일이 일부만 남았어요. 원래 내용은 서버의 ${error.backup}에, 새 내용은 ${error.temp}에 있어요`)
        // 손대지 않고 기다리다 만 것이라 덮어쓰겠다는 답은 다시 쓸 수 있다
        if (error.kind === 'busy') known.offer = offered
        if (error.kind !== 'unknown') return fail(error.kind, SAVE_MESSAGES[error.kind])
        const sum = await cksumInPieces(bytes)
        unsure.set(key, [...(unsure.get(key) ?? []), { real: known.real, temp: error.temp!, ...(error.backup && { backup: error.backup }), ...(error.run && { run: error.run }), cksum: sum, bound: known.bound, ...(asAdmin && { admin: true as const }) }])
        return fail('unknown', `저장이 끝났는지 확인하지 못했어요. 새 내용은 서버의 ${error.temp}에 있어요`)
      }
      // 명령을 보낸 뒤의 일은 saveFile이 unknown으로 알린다. 여기는 그 전이다
      for (const temp of kept) temps.add(temp)
      const why = error instanceof SudoError ? sudoFailure(error) : error instanceof FileError ? error : undefined
      if (why && why.kind !== 'failed' && why.kind !== 'disconnected') return fail(why.kind, why.kind === 'permission' ? SAVE_MESSAGES.permission : FILE_MESSAGES[why.kind])
      return fail('disconnected', started ? SAVE_MESSAGES.upload : SAVE_MESSAGES.disconnected)
    } finally {
      saving.delete(key)
      going.delete(file)
    }
  }

  /**
   * 끝을 모르고 끝난 저장을 다시 연결된 뒤에 한 번 본다. 서버의 내용이 새 내용과 같으면 저장된 것이다.
   * 아니거나 알 수 없으면 null
   */
  async function settle(serverId: string, path: string): Promise<SaveOutcome | null> {
    const key = openedKey(serverId, path)
    const server = data.servers.get(serverId)
    const known = held.get(key)
    const last = unsure.get(key)?.at(-1)
    if (!server || !known || !last || !stillBound(last.bound, server) || !sameBound(last.bound, known.bound) || saving.has(key)) return null
    const max = data.settings.get().files.editMaxMB * 1024 * 1024
    const result = await ask(serverId, async (session, connection) => {
      const look = async (using: Session, asker: Asker) => {
        let read = await readCurrent(using, known.real, { ...readLimits(max), ...smaller }, new AbortController().signal)
        let sum = read.bytes && (await cksumInPieces(read.bytes))
        // 옛것도 새것도 아니면 서버에서 아직 쓰는 중일 수 있다. 몇 번 더 본다
        for (let i = 0; i < settleRetries && sum !== last.cksum && sum !== known.snapshot.cksum; i++) {
          await new Promise((resolve) => setTimeout(resolve, settleMs))
          read = await readCurrent(using, known.real, { ...readLimits(max), ...smaller }, new AbortController().signal)
          sum = read.bytes && (await cksumInPieces(read.bytes))
        }
        const { attrs, bytes } = read
        if (!bytes || sum !== last.cksum || held.get(key) !== known) return null
        // 견주는 중인 글의 사본을 지우면, 그 글이 되돌릴 때 원래 파일이 빈다
        if (!(await quiet(server, known.real, asker, new AbortController().signal, { pollMs: settleMs, maxMs: settleRetries * settleMs }))) return null
        await forgetUnsure(serverId, known.real, last.bound, using)
        const snapshot: Snapshot = { size: bytes.length, modifiedAt: attrs.modifiedAt, mode: attrs.mode, cksum: last.cksum }
        return outcome({ snapshot, uid: attrs.uid }, hold(key, { ...known, offer: undefined, snapshot }))
      }
      // 저절로 하는 것이라 비밀번호를 묻지 않는다
      const target = { connection, server: { id: server.id, name: server.name }, log }
      if (!known.admin && !last.admin) return look(session, { run: (script, limits) => runScript(target, script, limits) })
      return admin.ready(server, connection) ? asRoot(server, connection, (root) => look(root.session, { run: root.run, root: true }), { reading: true, passive: true }) : null
    })
    return result.ok ? result.value : null
  }

  /** 탭으로 돌아왔을 때 가볍게 본다. 읽은 적이 없거나 알 수 없으면 null */
  async function check(serverId: string, path: string): Promise<FileState | null> {
    const key = openedKey(serverId, path)
    const known = held.get(key)
    const server = data.servers.get(serverId)
    // 저절로 하는 확인이라 로그인하지 않는다. 닫혀 있으면 넘어간다(저장할 때 어차피 견준다)
    if (!known || !server || saving.has(key) || !links.isOpen(server)) return null
    const result = await ask(serverId, async (session, connection): Promise<FileState | null> => {
      const state = async (using: Session): Promise<FileState> => {
        const now = await look(using, path)
        if (!now) return 'gone'
        // 서버의 값끼리만 견준다
        // 고친 때 0은 저장한 뒤에 보지 못한 것이다
        return now.size === known.snapshot.size && (known.snapshot.modifiedAt === 0 || now.modifiedAt === known.snapshot.modifiedAt) ? 'same' : 'changed'
      }
      if (!known.admin) return state(session)
      // 관리자 파일은 통로가 열려 있을 때만. 저절로 sudo를 부르지 않는다
      return admin.isOpen(server, connection) ? admin.use(server, connection, (root) => state(root.session), { reading: true, passive: true }) : null
    })
    // 보는 동안 저장했거나 다시 읽었으면 낡은 답이다
    return result.ok && held.get(key) === known ? result.value : null
  }

  /** path나 그 안의 것. key는 '서버\0경로' */
  const under = (key: string, serverId: string, path: string): boolean => key === openedKey(serverId, path) || key.startsWith(`${openedKey(serverId, path)}/`)

  const work = createFileWork({
    use: links.use,
    countMs,
    stopMs,
    uidMs,
    admin: {
      route: (server, session, connection, path) => adminRoute(admin, server, session, connection, path, true),
      run: (server, connection, job, reading) =>
        asRoot(server, connection, job, { reading }).catch((error: unknown) => {
          throw error instanceof SudoError ? sudoFailure(error) : error
        }),
      // 파일의 저장을 확인한 것(경로)과 섞이지 않는 이름
      confirm: (serverId, folder) => admin.confirm(serverId, `dir:${folder}`)
    },
    server: (serverId) => data.servers.get(serverId),
    log,
    limits,
    busy: (serverId, path) => [...saving.keys(), ...reading.keys()].some((key) => under(key, serverId, path) || under(`${serverId}\0${held.get(key)?.real}`, serverId, path)),
    // 읽어 둔 것과 끝을 모르는 저장을 새 경로로. 링크를 거쳐 연 것의 진짜 자리도
    moved(serverId, { from, to, realFrom, realTo }) {
      const rebase = (path: string, old: string, next: string): string => (path === old || path.startsWith(`${old}/`) ? next + path.slice(old.length) : path)
      for (const map of [held, unsure] as Map<string, unknown>[]) {
        for (const [key, value] of [...map]) {
          if (!key.startsWith(`${serverId}\0`)) continue
          const next = openedKey(serverId, rebase(key.slice(serverId.length + 1), from, to))
          if (next === key) continue
          map.delete(key)
          map.set(next, value)
        }
      }
      for (const [key, value] of held) if (key.startsWith(`${serverId}\0`)) value.real = rebase(value.real, realFrom, realTo)
      for (const [key, list] of unsure) if (key.startsWith(`${serverId}\0`)) for (const entry of list) entry.real = rebase(entry.real, realFrom, realTo)
    }
  })

  return {
    work,
    read,
    save,
    settle,
    /** 업로드가 보낸 뒤에 다시 본다: targets를 지금 저장하는 중이거나 끝을 모른다 */
    holds: (serverId: string, target: string): boolean => going.has(openedKey(serverId, target)) || earlierOf(serverId, target).some((entry) => entry.run !== undefined && !entry.ended),
    /** targets 가운데 저장하는 중이거나 저장의 글이 아직 도는 것. 업로드가 덮기 앞에 묻는다 */
    async writing(server: Server, asker: Asker, targets: Iterable<string>): Promise<Set<string>> {
      const busy = new Set<string>()
      for (const target of targets) {
        if (going.has(openedKey(server.id, target))) busy.add(target)
        else for (const entry of earlierOf(server.id, target)) if (await stillRunning(entry, asker, new AbortController().signal)) busy.add(target)
      }
      return busy
    },
    check,
    /** 읽는 중인 파일에서 지금까지 받은 양 */
    progress: (serverId: string, path: string): { got: number; total: number } | null => reading.get(openedKey(serverId, path))?.progress ?? null,
    drop: (serverId: string, path: string): void => forget(openedKey(serverId, path)),
    /** 서버에 다시 연결됐다. 남은 임시 파일이 있으면 지우러 간다 */
    connected: (serverId: string): void => {
      if (leftover.get(serverId)?.size) void ask(serverId, async () => {})
    },
    home: (serverId: string): Promise<Result<string>> => ask(serverId, loginFolder),
    /** path는 정리한 절대 경로 */
    list: (serverId: string, path: string): Promise<Result<FileList>> =>
      ask(serverId, async (session, connection) => {
        const server = data.servers.get(serverId)
        if (!server) throw new FileError('failed')
        const { value, admin: root } = await either(server, session, connection, path, (using) => listFolder(using, path, limits))
        return { ...value, ...(root && { admin: true as const }) }
      }),
    /** 관리자 권한으로 하려면 비밀번호를 받아야 하는지, 이 파일의 저장을 이미 확인했는지 */
    sudoAsks: async (serverId: string, path?: string, folder?: boolean): Promise<Result<SudoAsks>> =>
      ask(serverId, async (_session, connection) => {
        const server = data.servers.get(serverId)
        if (!server) throw new FileError('failed')
        const probe = await admin.probe(server, connection)
        const password = probe.sudo !== 'nopass' && !admin.ready(server, connection)
        return { password, confirmed: !password && path !== undefined && admin.isConfirmed(serverId, folder ? `dir:${path}` : path) }
      }),
    /** 비밀번호가 맞으면 기억하고 관리자 통로를 연다. 비밀번호가 지나는 길은 여기 하나다 */
    async unlock(serverId: string, password: string): Promise<Result<true>> {
      const bytes = Buffer.from(password, 'utf8')
      const asking = Symbol()
      unlocking.set(serverId, asking)
      const lockedBefore = locks
      const saved = data.servers.get(serverId)
      // 연결을 기다리는 동안 화면을 잠가도 무효가 되게 지금 맡긴다
      const got = saved && admin.receive(saved, bytes)
      const wanted = (): boolean => unlocking.get(serverId) === asking && (got?.valid() ?? false)
      try {
        const result = await ask(
          serverId,
          async (_session, connection): Promise<true> => {
            const server = data.servers.get(serverId)
            if (!server) throw new FileError('failed')
            const probe = await admin.probe(server, connection)
            if (probe.sudo === 'none') throw new FileError('sudo-unusable')
            if (!probe.sftpServer) throw new FileError('no-admin')
            if (!wanted()) throw new FileError('cancelled')
            try {
              await admin.unlock(server, connection, bytes, wanted)
            } catch (error) {
              if (!(error instanceof SudoError)) throw error
              // 묻기 전에 그만뒀거나 잠가서 안 보낸 것은 틀린 비밀번호가 아니다
              if (!wanted()) throw new FileError('cancelled')
              throw new FileError(error.kind === 'wrong' || error.kind === 'need-password' ? 'wrong-password' : sudoFailure(error).kind)
            }
            if (!wanted()) throw new FileError('cancelled')
            // 앞서 끊겨 남은 root의 임시 파일이 있으면 통로가 열린 김에 지운다
            if (rootLeftover.get(serverId)?.size && admin.isOpen(server, connection)) await asRoot(server, connection, async () => {}, { reading: false }).catch(() => {})
            return true
          },
          // 비밀번호 창에 뜨는 말이라 파일을 읽는 말을 쓰지 않는다
          { ...FILE_MESSAGES, disconnected: '연결이 끊겼어요', failed: '서버가 제때 답하지 않아서 확인하지 못했어요. 다시 해 주세요' }
        )
        // 창을 닫은 것이 아니라 그사이 잠겨서 안 보낸 것이면 까닭을 말한다
        const locked = locks !== lockedBefore && unlocking.get(serverId) === asking
        return !result.ok && result.code === 'cancelled' && locked ? fail('locked', '화면이 잠겨서 비밀번호를 쓰지 않았어요. 다시 넣어 주세요') : result
      } finally {
        if (unlocking.get(serverId) === asking) unlocking.delete(serverId)
        got?.done()
        bytes.fill(0)
      }
    },
    /** 비밀번호를 확인하는 중에 창을 닫았다. 맞았어도 기억하지 않는다 */
    unlockCancel: (serverId: string): void => void unlocking.delete(serverId),
    /** 화면 잠금, 잠자기. 기억한 비밀번호를 지우고 통로를 닫는다 */
    forgetAdmin: (): void => {
      locks++
      admin.forgetAll()
    },
    remembersAdmin: admin.remembered,
    serversChanged: (): void => {
      admin.serversChanged((id) => data.servers.get(id))
      links.serversChanged((id) => data.servers.get(id))
      for (const key of [...held.keys(), ...reading.keys()]) if (!data.servers.get(key.slice(0, key.indexOf('\0')))) forget(key)
      for (const temps of [leftover, rootLeftover]) for (const id of [...temps.keys()]) if (!data.servers.get(id)) temps.delete(id)
      for (const key of [...unsure.keys()]) if (!data.servers.get(key.slice(0, key.indexOf('\0')))) unsure.delete(key)
    },
    probe: links.probe,
    closeAll: (): void => {
      for (const key of [...held.keys(), ...reading.keys()]) forget(key)
      for (const cancel of saving.values()) cancel.abort()
      admin.forgetAll()
      links.closeAll()
    },
    count: links.count
  }
}

export type ServerFiles = ReturnType<typeof createServerFiles>

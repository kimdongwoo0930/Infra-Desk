// 서버의 파일. 화면에는 정한 실패 종류와 우리 글만 보낸다(서버의 오류 글은 보내지 않는다).
// 읽기는 명령 기록에 남기지 않는다. Electron을 가져오지 않는다
import type { FileList, FileState, OpenedFile, SaveOutcome } from '../../../shared/models/files'
import type { Server } from '../../../shared/models/server'
import type { Result } from '../../../shared/models/result'
import { NOISY_SHELL } from '../../../shared/rules/fileMessage'
import { fail } from '../../../shared/rules/serverRules'
import { isCleanPath } from '../../../shared/rules/path'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { fileSnapshotsMax, settleEveryMs, settleRetries, sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import type { DataService } from '../../store/dataService'
import { createFileLinks, type FileLinksOptions } from './links'
import { FileError, listFolder, loginFolder, type FileFailure, type ListLimits } from './list'
import { cksumInPieces } from './cksum'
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
  failed: '폴더를 읽지 못했어요'
}

/** 파일을 열 때는 말이 다르다 */
const FILE_MESSAGES: Record<FileFailure, string> = {
  ...MESSAGES,
  permission: '권한이 없어서 열 수 없어요',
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
  disconnected: '연결이 끊겨서 저장하지 못했어요. 서버의 파일은 그대로예요'
}

/** 파일을 묶어 두는 곳. 하나라도 바뀌면 같은 경로라도 다른 서버의 것일 수 있다 */
interface Bound {
  address: string
  /** 처음 연결하며 적기 전일 수 있다 */
  fingerprint?: string
}
const boundTo = (server: Server): Bound => ({ address: [server.host, server.port, server.user].join('\0'), fingerprint: server.hostKey?.fingerprint })
const stillBound = (bound: Bound, server: Server): boolean => {
  const now = boundTo(server)
  return sameBound(bound, now)
}
/** then의 지문이 아직 없었으면 주소와 사용자만 본다 */
const sameBound = (then: Bound, now: Bound): boolean => now.address === then.address && (then.fingerprint === undefined || now.fingerprint === then.fingerprint)

export interface ServerFilesOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  /** 저장의 명령을 적는 곳 */
  log: Recorder
  idleMs?: () => number
  openMs?: number
  requestMs?: number
  probeMs?: number
  limits?: ListLimits
  /** 시험에서 작은 값을 쓴다 */
  copyMs?: number
  /** 시험에서 작은 값을 쓴다 */
  settleEveryMs?: number
  /** 시험에서 작은 값을 쓴다 */
  readLimits?: Partial<ReadLimits>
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
  snapshot: Snapshot
  /** 다툼이나 없어짐을 알리며 준 번호. 화면이 본 그 모습에만 듣고 한 번만 쓴다 */
  offer?: { ticket: number; snapshot: Snapshot }
}

/** 끝을 모르고 끝난 저장. temp에 새 내용이 있다 */
interface Unsure {
  temp: string
  cksum: string
  /** 원래 내용의 사본이 남았을 수 있는 곳 */
  backup?: string
  bound: Bound
}

export function createServerFiles({ data, log, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, probeMs = wakeProbeMs, limits, copyMs, settleEveryMs: settleMs = settleEveryMs, readLimits: smaller }: ServerFilesOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })

  /** 아래 셋은 서버 id와 경로마다 하나 */
  const held = new Map<string, Held>()
  const reading = new Map<string, { cancel: AbortController; progress?: { got: number; total: number } }>()
  const saving = new Map<string, AbortController>()
  const unsure = new Map<string, Unsure[]>()
  /** 서버마다 아직 못 지운 임시 파일. 앱이 켜져 있는 동안 기억했다가 다음 연결에서 지운다 */
  const leftover = new Map<string, Set<string>>()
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

  /** 끊겨서 남은 임시 파일을 지운다. 올리는 중인 것이 있는 서버는 다음에 */
  async function sweep(serverId: string, session: Session): Promise<void> {
    const paths = leftover.get(serverId)
    if (!paths?.size || [...saving.keys()].some((key) => key.startsWith(`${serverId}\0`))) return
    for (const path of [...paths]) if (await removeTemp(session, path)) paths.delete(path)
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
      async (session) => {
        if (mine.cancel.signal.aborted) throw new FileError('cancelled')
        const server = data.servers.get(serverId)
        if (!server) throw new FileError('failed')
        // 링크면 가리키는 파일을 지금 정해서 읽고, 저장도 거기에 한다. 모르면 받은 경로 그대로
        const target = await session.realpath(path).catch(() => undefined)
        const real = isCleanPath(target) ? target : path
        const { file, snapshot } = await readFile(session, real, { ...readLimits(max), ...smaller }, mine.cancel.signal, (got, total) => (mine.progress = { got, total }))
        if (mine.cancel.signal.aborted) throw new FileError('cancelled')
        const ticket = hold(key, { bound: boundTo(server), bom: file.bom, whole: file.content.kind === 'whole', real, snapshot })
        return { ticket, ...file, ...(real !== path && { realPath: real }) }
      },
      FILE_MESSAGES
    )
    if (reading.get(key) === mine) reading.delete(key)
    return mine.cancel.signal.aborted ? fail('cancelled', FILE_MESSAGES.cancelled) : result
  }

  const temporaries = (serverId: string): Set<string> => {
    const temps = leftover.get(serverId) ?? new Set<string>()
    leftover.set(serverId, temps)
    return temps
  }

  /** 제대로 저장했으면 앞서 남겨 둔 사본은 필요 없다 */
  async function forgetUnsure(serverId: string, key: string, bound: Bound, session: Session): Promise<void> {
    for (const entry of unsure.get(key) ?? []) {
      if (!sameBound(entry.bound, bound)) continue
      for (const path of [entry.temp, entry.backup]) if (path && !(await removeTemp(session, path))) temporaries(serverId).add(path)
    }
    unsure.delete(key)
  }

  const outcome = (saved: { snapshot: Snapshot; uid?: number }, ticket: number): SaveOutcome => ({
    kind: 'saved',
    ticket,
    size: saved.snapshot.size,
    mode: saved.snapshot.mode,
    ...(saved.uid !== undefined && { uid: saved.uid })
  })

  async function save(serverId: string, path: string, ticket: number, text: string): Promise<Result<SaveOutcome>> {
    const key = openedKey(serverId, path)
    const server = data.servers.get(serverId)
    const known = held.get(key)
    const offered = known?.offer?.ticket === ticket ? known.offer : undefined
    if (!server || !known || !known.whole || (known.ticket !== ticket && !offered)) return fail('stale', '다시 읽은 뒤에 저장해 주세요')
    if (!stillBound(known.bound, server)) return fail('server-changed', '서버 정보가 바뀌어서 저장하지 않았어요')
    if (saving.has(key)) return fail('busy', '저장 중이에요')
    // 짝 없는 서로게이트는 UTF-8로 옮기면 다른 글자가 된다
    if (/\p{Cs}/u.test(text)) return fail('bad-text', '저장할 수 없는 글자가 있어요')
    const maxMB = data.settings.get().files.editMaxMB
    const max = maxMB * 1024 * 1024
    const tooBig = fail('too-big', `${maxMB}MB까지 저장할 수 있어요`)
    if (text.length > max) return tooBig
    const body = Buffer.from(text, 'utf8')
    const bytes = known.bom ? Buffer.concat([BOM, body]) : body
    if (bytes.length > max) return tooBig

    const cancel = new AbortController()
    saving.set(key, cancel)
    delete known.offer
    const temps = temporaries(serverId)
    let kept: string | undefined
    let started = false
    try {
      const saved = await links.use(server, async (session, connection) => {
        started = true
        const result = await saveFile({
          session,
          target: { connection, server: { id: server.id, name: server.name }, log },
          path: known.real,
          bytes,
          seen: offered?.snapshot ?? known.snapshot,
          limits: { ...readLimits(max), ...smaller },
          signal: cancel.signal,
          copyMs,
          temps: {
            made: (temp) => void temps.add(temp),
            gone: (temp) => void temps.delete(temp),
            keep: (temp) => {
              kept = temp
              temps.delete(temp)
            }
          }
        })
        if (result.kind === 'saved') await forgetUnsure(serverId, key, known.bound, session)
        return result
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
        if (error.kind !== 'unknown') return fail(error.kind, SAVE_MESSAGES[error.kind])
        const sum = await cksumInPieces(bytes)
        unsure.set(key, [...(unsure.get(key) ?? []), { temp: error.temp!, ...(error.backup && { backup: error.backup }), cksum: sum, bound: known.bound }])
        return fail('unknown', `저장이 끝났는지 확인하지 못했어요. 새 내용은 서버의 ${error.temp}에 있어요`)
      }
      // 명령을 보낸 뒤의 일은 saveFile이 unknown으로 알린다. 여기는 그 전이다
      if (kept) temps.add(kept)
      return fail('disconnected', started ? SAVE_MESSAGES.upload : SAVE_MESSAGES.disconnected)
    } finally {
      saving.delete(key)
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
    const result = await ask(serverId, async (session) => {
      let read = await readCurrent(session, known.real, { ...readLimits(max), ...smaller }, new AbortController().signal)
      let sum = read.bytes && (await cksumInPieces(read.bytes))
      // 옛것도 새것도 아니면 서버에서 아직 쓰는 중일 수 있다. 몇 번 더 본다
      for (let i = 0; i < settleRetries && sum !== last.cksum && sum !== known.snapshot.cksum; i++) {
        await new Promise((resolve) => setTimeout(resolve, settleMs))
        read = await readCurrent(session, known.real, { ...readLimits(max), ...smaller }, new AbortController().signal)
        sum = read.bytes && (await cksumInPieces(read.bytes))
      }
      const { attrs, bytes } = read
      if (!bytes || sum !== last.cksum || held.get(key) !== known) return null
      await forgetUnsure(serverId, key, last.bound, session)
      const snapshot: Snapshot = { size: bytes.length, modifiedAt: attrs.modifiedAt, mode: attrs.mode, cksum: last.cksum }
      return outcome({ snapshot, uid: attrs.uid }, hold(key, { ...known, offer: undefined, snapshot }))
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
    const result = await ask(serverId, async (session): Promise<FileState> => {
      const now = await look(session, path)
      if (!now) return 'gone'
      // 서버의 값끼리만 견준다
      // 고친 때 0은 저장한 뒤에 보지 못한 것이다
      return now.size === known.snapshot.size && (known.snapshot.modifiedAt === 0 || now.modifiedAt === known.snapshot.modifiedAt) ? 'same' : 'changed'
    })
    // 보는 동안 저장했거나 다시 읽었으면 낡은 답이다
    return result.ok && held.get(key) === known ? result.value : null
  }

  return {
    read,
    save,
    settle,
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
    list: (serverId: string, path: string): Promise<Result<FileList>> => ask(serverId, (session) => listFolder(session, path, limits)),
    serversChanged: (): void => {
      links.serversChanged((id) => data.servers.get(id))
      for (const key of [...held.keys(), ...reading.keys()]) if (!data.servers.get(key.slice(0, key.indexOf('\0')))) forget(key)
      for (const id of [...leftover.keys()]) if (!data.servers.get(id)) leftover.delete(id)
      for (const key of [...unsure.keys()]) if (!data.servers.get(key.slice(0, key.indexOf('\0')))) unsure.delete(key)
    },
    probe: links.probe,
    closeAll: (): void => {
      for (const key of [...held.keys(), ...reading.keys()]) forget(key)
      for (const cancel of saving.values()) cancel.abort()
      links.closeAll()
    },
    count: links.count
  }
}

export type ServerFiles = ReturnType<typeof createServerFiles>

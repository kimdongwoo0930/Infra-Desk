// 서버의 파일. 화면에는 정한 실패 종류와 우리 글만 보낸다(서버의 오류 글은 보내지 않는다).
// 읽기는 명령 기록에 남기지 않는다. Electron을 가져오지 않는다
import type { FileList, OpenedFile } from '../../../shared/models/files'
import type { Result } from '../../../shared/models/result'
import { NOISY_SHELL } from '../../../shared/rules/fileMessage'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { fileSnapshotsMax, sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import type { DataService } from '../../store/dataService'
import { createFileLinks, type FileLinksOptions } from './links'
import { FileError, listFolder, loginFolder, type FileFailure, type ListLimits } from './list'
import { readFile, readLimits, type ReadLimits, type Snapshot } from './read'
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

export interface ServerFilesOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  idleMs?: () => number
  openMs?: number
  requestMs?: number
  probeMs?: number
  limits?: ListLimits
  /** 시험에서 작은 값을 쓴다 */
  readLimits?: Partial<ReadLimits>
}

interface Opened {
  cancel: AbortController
  ticket: number
  snapshot?: Snapshot
  /** 읽는 동안만 */
  progress?: { got: number; total: number }
}

export function createServerFiles({ data, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, probeMs = wakeProbeMs, limits, readLimits: smaller }: ServerFilesOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })

  /** 열어 둔 파일. 서버 id와 경로마다 하나 */
  const opened = new Map<string, Opened>()
  const openedKey = (serverId: string, path: string): string => `${serverId}\0${path}`
  let tickets = 0

  function forget(key: string): void {
    opened.get(key)?.cancel.abort()
    opened.delete(key)
  }

  async function ask<T>(serverId: string, work: (session: Session) => Promise<T>, messages = MESSAGES): Promise<Result<T>> {
    const server = data.servers.get(serverId)
    if (!server) return fail('failed', messages.failed)
    try {
      return { ok: true, value: await links.use(server, work) }
    } catch (error) {
      let kind = error instanceof FileError ? error.kind : 'failed'
      if (kind === 'disconnected' && messages === MESSAGES) kind = 'failed'
      return fail(kind, messages[kind])
    }
  }

  async function read(serverId: string, path: string): Promise<Result<OpenedFile>> {
    const key = openedKey(serverId, path)
    forget(key)
    const mine: Opened = { cancel: new AbortController(), ticket: ++tickets }
    opened.set(key, mine)
    while (opened.size > fileSnapshotsMax) forget(opened.keys().next().value!)
    const max = data.settings.get().files.editMaxMB * 1024 * 1024
    const result = await ask(
      serverId,
      async (session) => {
        if (mine.cancel.signal.aborted) throw new FileError('cancelled')
        const { file, snapshot } = await readFile(session, path, { ...readLimits(max), ...smaller }, mine.cancel.signal, (got, total) => (mine.progress = { got, total }))
        mine.snapshot = snapshot
        mine.progress = undefined
        return { ticket: mine.ticket, ...file }
      },
      FILE_MESSAGES
    )
    if (mine.cancel.signal.aborted) return fail('cancelled', FILE_MESSAGES.cancelled)
    if (!result.ok && opened.get(key) === mine) opened.delete(key)
    return result
  }

  return {
    read,
    /** 읽는 중인 파일에서 지금까지 받은 양 */
    progress: (serverId: string, path: string): { got: number; total: number } | null => opened.get(openedKey(serverId, path))?.progress ?? null,
    drop: (serverId: string, path: string): void => forget(openedKey(serverId, path)),
    /** 다음 저장이 쓴다 */
    snapshot: (serverId: string, path: string): Snapshot | undefined => opened.get(openedKey(serverId, path))?.snapshot,
    home: (serverId: string): Promise<Result<string>> => ask(serverId, loginFolder),
    /** path는 정리한 절대 경로 */
    list: (serverId: string, path: string): Promise<Result<FileList>> => ask(serverId, (session) => listFolder(session, path, limits)),
    serversChanged: (): void => {
      links.serversChanged((id) => data.servers.get(id))
      for (const key of [...opened.keys()]) if (!data.servers.get(key.slice(0, key.indexOf('\0')))) forget(key)
    },
    probe: links.probe,
    closeAll: (): void => {
      for (const key of [...opened.keys()]) forget(key)
      links.closeAll()
    },
    count: links.count
  }
}

export type ServerFiles = ReturnType<typeof createServerFiles>

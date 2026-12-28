// 서버의 파일. 화면에는 정한 실패 종류와 우리 글만 보낸다(서버의 오류 글은 보내지 않는다).
// 읽기는 명령 기록에 남기지 않는다. Electron을 가져오지 않는다
import type { FileList } from '../../../shared/models/files'
import type { Result } from '../../../shared/models/result'
import { fail } from '../../../shared/rules/serverRules'
import { minuteMs } from '../../../shared/config/time'
import { wakeProbeMs } from '../../config/ssh'
import { sftpOpenTimeoutMs, sftpRequestTimeoutMs } from '../../config/serverFiles'
import type { DataService } from '../../store/dataService'
import { createFileLinks, type FileLinksOptions } from './links'
import { FileError, listFolder, loginFolder, type FileFailure, type ListLimits } from './list'
import type { Session } from './session'

const MESSAGES: Record<FileFailure, string> = {
  permission: '권한이 없어서 볼 수 없어요',
  'not-found': '없는 폴더예요',
  'not-dir': '폴더가 아니에요',
  'no-sftp': '이 서버는 SFTP를 지원하지 않아요',
  failed: '폴더를 읽지 못했어요'
}

export interface ServerFilesOptions extends Pick<FileLinksOptions, 'connect'> {
  data: DataService
  idleMs?: () => number
  openMs?: number
  requestMs?: number
  probeMs?: number
  limits?: ListLimits
}

export function createServerFiles({ data, connect, idleMs, openMs = sftpOpenTimeoutMs, requestMs = sftpRequestTimeoutMs, probeMs = wakeProbeMs, limits }: ServerFilesOptions) {
  const links = createFileLinks({ connect, openMs, requestMs, probeMs, idleMs: idleMs ?? (() => data.settings.get().servers.idleCloseMin * minuteMs) })

  async function ask<T>(serverId: string, work: (session: Session) => Promise<T>): Promise<Result<T>> {
    const server = data.servers.get(serverId)
    if (!server) return fail('failed', MESSAGES.failed)
    try {
      return { ok: true, value: await links.use(server, work) }
    } catch (error) {
      const kind = error instanceof FileError ? error.kind : 'failed'
      return fail(kind, MESSAGES[kind])
    }
  }

  return {
    home: (serverId: string): Promise<Result<string>> => ask(serverId, loginFolder),
    /** path는 정리한 절대 경로 */
    list: (serverId: string, path: string): Promise<Result<FileList>> => ask(serverId, (session) => listFolder(session, path, limits)),
    serversChanged: (): void => links.serversChanged((id) => data.servers.get(id)),
    probe: links.probe,
    closeAll: links.closeAll,
    count: links.count
  }
}

export type ServerFiles = ReturnType<typeof createServerFiles>

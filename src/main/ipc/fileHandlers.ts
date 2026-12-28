// 화면이 파일에 보낸 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import { fail } from '../../shared/rules/serverRules'
import { isCleanPath, isServerPath, normalizePath } from '../../shared/rules/path'
import type { ServerFiles } from '../ssh/files/files'
import type { DataService } from '../store/dataService'
import { isId } from './validate'

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')

export function createFileHandlers(files: Pick<ServerFiles, 'home' | 'list' | 'read' | 'save' | 'settle' | 'check' | 'progress' | 'drop'>, data: Pick<DataService, 'servers'>) {
  const known = (id: unknown): id is string => isId(id) && data.servers.get(id) !== undefined
  return {
    home: (serverId: unknown) => (known(serverId) ? files.home(serverId) : invalid()),
    list: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.list(serverId, normalizePath(path)) : invalid()),
    read: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.read(serverId, normalizePath(path)) : invalid()),
    // 저장은 경로를 고쳐 주지 않는다. ..이나 겹친 /가 있으면 거절한다
    save: (serverId: unknown, path: unknown, ticket: unknown, text: unknown) =>
      known(serverId) && isCleanPath(path) && Number.isSafeInteger(ticket) && typeof text === 'string' ? files.save(serverId, path, ticket as number, text) : invalid(),
    settle: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.settle(serverId, normalizePath(path)) : null),
    check: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.check(serverId, normalizePath(path)) : null),
    progress: (serverId: unknown, path: unknown) => (isId(serverId) && isServerPath(path) ? files.progress(serverId, normalizePath(path)) : null),
    // 지운 서버의 것도 버릴 수 있게 서버가 있는지는 보지 않는다
    drop: (serverId: unknown, path: unknown) => {
      if (isId(serverId) && isServerPath(path)) files.drop(serverId, normalizePath(path))
    }
  }
}

/** ipcMain에 올리는 모양 */
export function fileChannels(files: Pick<ServerFiles, 'home' | 'list' | 'read' | 'save' | 'settle' | 'check' | 'progress' | 'drop'>, data: Pick<DataService, 'servers'>) {
  const h = createFileHandlers(files, data)
  return { [INVOKE.filesHome]: h.home, [INVOKE.filesList]: h.list, [INVOKE.filesRead]: h.read, [INVOKE.filesProgress]: h.progress, [INVOKE.filesSave]: h.save, [INVOKE.filesCheck]: h.check, [INVOKE.filesSettle]: h.settle, [INVOKE.filesDrop]: h.drop } satisfies Record<string, (...args: unknown[]) => unknown>
}

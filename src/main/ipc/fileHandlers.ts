// 화면이 파일에 보낸 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import { serverPathMaxBytes } from '../../shared/config/limits'
import { fail } from '../../shared/rules/serverRules'
import { normalizePath } from '../../shared/rules/path'
import type { ServerFiles } from '../ssh/files/files'
import type { DataService } from '../store/dataService'
import { isId } from './validate'

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')

const isPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/') && !value.includes('\0') && Buffer.byteLength(value) <= serverPathMaxBytes

export function createFileHandlers(files: Pick<ServerFiles, 'home' | 'list'>, data: Pick<DataService, 'servers'>) {
  const known = (id: unknown): id is string => isId(id) && data.servers.get(id) !== undefined
  return {
    home: (serverId: unknown) => (known(serverId) ? files.home(serverId) : invalid()),
    list: (serverId: unknown, path: unknown) => (known(serverId) && isPath(path) ? files.list(serverId, normalizePath(path)) : invalid())
  }
}

/** ipcMain에 올리는 모양 */
export function fileChannels(files: Pick<ServerFiles, 'home' | 'list'>, data: Pick<DataService, 'servers'>) {
  const h = createFileHandlers(files, data)
  return { [INVOKE.filesHome]: h.home, [INVOKE.filesList]: h.list } satisfies Record<string, (...args: unknown[]) => unknown>
}

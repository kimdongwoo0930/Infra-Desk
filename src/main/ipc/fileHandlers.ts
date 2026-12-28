// 화면이 파일에 보낸 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import { fail } from '../../shared/rules/serverRules'
import { fileSelectionMax } from '../../shared/config/limits'
import { sudoPasswordMaxChars } from '../config/serverFiles'
import { isCleanPath, isServerPath, normalizePath } from '../../shared/rules/path'
import type { ServerFiles } from '../ssh/files/files'
import type { PasteMode } from '../../shared/models/files'
import type { DataService } from '../store/dataService'
import { isId } from './validate'

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')

/** 지우고 바꾸는 일은 경로를 고쳐 주지 않는다. /도 받지 않는다 */
const isItem = (path: unknown): path is string => isCleanPath(path) && path !== '/'
const isItems = (paths: unknown): paths is string[] => Array.isArray(paths) && paths.length > 0 && paths.length <= fileSelectionMax && paths.every(isItem)
// 이름의 규칙은 files.work가 본다. 여기서는 터무니없이 긴 것만 막는다
const isName = (name: unknown): name is string => typeof name === 'string' && name.length <= 1024
/** 없거나 참·거짓 */
const isFlag = (value: unknown): value is boolean | undefined => value === undefined || typeof value === 'boolean'
const PASTE_MODES: readonly PasteMode[] = ['new', 'rename', 'overwrite']

type HandledFiles = Pick<ServerFiles, 'home' | 'list' | 'read' | 'save' | 'settle' | 'check' | 'progress' | 'drop' | 'sudoAsks' | 'unlock' | 'unlockCancel' | 'work'>

export function createFileHandlers(files: HandledFiles, data: Pick<DataService, 'servers'>) {
  const known = (id: unknown): id is string => isId(id) && data.servers.get(id) !== undefined
  return {
    home: (serverId: unknown) => (known(serverId) ? files.home(serverId) : invalid()),
    list: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.list(serverId, normalizePath(path)) : invalid()),
    read: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.read(serverId, normalizePath(path)) : invalid()),
    // 저장은 경로를 고쳐 주지 않는다. ..이나 겹친 /가 있으면 거절한다
    save: (serverId: unknown, path: unknown, ticket: unknown, text: unknown, asAdmin?: unknown) =>
      known(serverId) && isCleanPath(path) && Number.isSafeInteger(ticket) && typeof text === 'string' && (asAdmin === undefined || typeof asAdmin === 'boolean')
        ? files.save(serverId, path, ticket as number, text, asAdmin === true)
        : invalid(),
    sudoAsks: (serverId: unknown, path?: unknown, folder?: unknown) =>
      known(serverId) && (path === undefined || isCleanPath(path)) && isFlag(folder) ? files.sudoAsks(serverId, path, folder === true) : invalid(),
    unlockCancel: (serverId: unknown) => void (known(serverId) && files.unlockCancel(serverId)),
    // 줄바꿈이 있으면 sudo에는 앞의 것만 가고 남은 것이 다음 입력이 된다
    unlock: (serverId: unknown, password: unknown) =>
      known(serverId) && typeof password === 'string' && password.length > 0 && password.length <= sudoPasswordMaxChars && !/[\r\n\0]/.test(password) ? files.unlock(serverId, password) : invalid(),
    settle: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.settle(serverId, normalizePath(path)) : null),
    check: (serverId: unknown, path: unknown) => (known(serverId) && isServerPath(path) ? files.check(serverId, normalizePath(path)) : null),
    progress: (serverId: unknown, path: unknown) => (isId(serverId) && isServerPath(path) ? files.progress(serverId, normalizePath(path)) : null),
    // 지운 서버의 것도 버릴 수 있게 서버가 있는지는 보지 않는다
    drop: (serverId: unknown, path: unknown) => {
      if (isId(serverId) && isServerPath(path)) files.drop(serverId, normalizePath(path))
    },
    create: (serverId: unknown, folder: unknown, name: unknown, kind: unknown, asAdmin?: unknown) =>
      known(serverId) && isCleanPath(folder) && isName(name) && (kind === 'file' || kind === 'dir') && isFlag(asAdmin) ? files.work.create(serverId, folder, name, kind, asAdmin === true) : invalid(),
    rename: (serverId: unknown, path: unknown, name: unknown, asAdmin?: unknown) =>
      known(serverId) && isItem(path) && isName(name) && isFlag(asAdmin) ? files.work.rename(serverId, path, name, asAdmin === true) : invalid(),
    removeLook: (serverId: unknown, paths: unknown, asAdmin?: unknown) => (known(serverId) && isItems(paths) && isFlag(asAdmin) ? files.work.removeLook(serverId, paths, asAdmin === true) : invalid()),
    removeCount: (serverId: unknown, ticket: unknown) => (known(serverId) && Number.isSafeInteger(ticket) ? files.work.removeCount(serverId, ticket as number) : invalid()),
    removeDrop: (serverId: unknown) => void (isId(serverId) && files.work.removeDrop(serverId)),
    remove: (serverId: unknown, ticket: unknown) => (known(serverId) && Number.isSafeInteger(ticket) ? files.work.remove(serverId, ticket as number) : invalid()),
    pasteLook: (serverId: unknown, sources: unknown, folder: unknown, asAdmin?: unknown) =>
      known(serverId) && isItems(sources) && isCleanPath(folder) && isFlag(asAdmin) ? files.work.pasteLook(serverId, sources, folder, asAdmin === true) : invalid(),
    paste: (serverId: unknown, source: unknown, folder: unknown, mode: unknown, asAdmin?: unknown, name?: unknown) =>
      known(serverId) && isItem(source) && isCleanPath(folder) && PASTE_MODES.includes(mode as PasteMode) && isFlag(asAdmin) && (name === undefined || isName(name))
        ? files.work.paste(serverId, source, folder, mode as PasteMode, asAdmin === true, name)
        : invalid(),
    pasteCancel: (serverId: unknown) => void (isId(serverId) && files.work.pasteCancel(serverId))
  }
}

/** ipcMain에 올리는 모양 */
export function fileChannels(files: HandledFiles, data: Pick<DataService, 'servers'>) {
  const h = createFileHandlers(files, data)
  return { [INVOKE.filesHome]: h.home, [INVOKE.filesList]: h.list, [INVOKE.filesRead]: h.read, [INVOKE.filesProgress]: h.progress, [INVOKE.filesSave]: h.save, [INVOKE.filesCheck]: h.check, [INVOKE.filesSettle]: h.settle, [INVOKE.filesDrop]: h.drop, [INVOKE.filesSudoAsks]: h.sudoAsks, [INVOKE.filesUnlock]: h.unlock, [INVOKE.filesUnlockCancel]: h.unlockCancel, [INVOKE.filesCreate]: h.create, [INVOKE.filesRename]: h.rename, [INVOKE.filesRemoveLook]: h.removeLook, [INVOKE.filesRemoveCount]: h.removeCount, [INVOKE.filesRemoveDrop]: h.removeDrop, [INVOKE.filesRemove]: h.remove, [INVOKE.filesPasteLook]: h.pasteLook, [INVOKE.filesPaste]: h.paste, [INVOKE.filesPasteCancel]: h.pasteCancel } satisfies Record<string, (...args: unknown[]) => unknown>
}

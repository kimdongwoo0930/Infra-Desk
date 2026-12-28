// 화면이 전송에 보낸 값을 여기서 모두 검사한다. 이 PC의 경로를 받는 곳은 없다. Electron을 가져오지 않는다
import { INVOKE } from '../../shared/bridge/bridge'
import type { NameAnswer } from '../../shared/models/transfer'
import { fail } from '../../shared/rules/serverRules'
import { fileSelectionMax } from '../../shared/config/limits'
import { isCleanPath } from '../../shared/rules/path'
import { transferMaxEntries } from '../config/transfer'
import type { Transfers } from '../ssh/transfer/transfers'
import type { DataService } from '../store/dataService'
import { isId } from './validate'

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')
const isItems = (paths: unknown): paths is string[] => Array.isArray(paths) && paths.length > 0 && paths.length <= fileSelectionMax && paths.every((path) => isCleanPath(path) && path !== '/')
const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

const isAnswer = (value: unknown): value is NameAnswer => {
  if (typeof value !== 'object' || value === null) return false
  const { key, do: what, name } = value as Record<string, unknown>
  if (!isNumber(key)) return false
  // 이름의 규칙은 plan.ts가 본다
  return what === 'overwrite' || what === 'skip' || what === 'merge' || (what === 'rename' && typeof name === 'string' && name.length <= 1024)
}
const isAnswers = (value: unknown): value is NameAnswer[] => Array.isArray(value) && value.length <= transferMaxEntries && value.every(isAnswer)

type Handled = Pick<Transfers, 'look' | 'lookCancel' | 'start' | 'checkName' | 'list' | 'cancel' | 'remove' | 'cancelAll' | 'clearDone' | 'reveal'>

export function createTransferHandlers(transfers: Handled, data: Pick<DataService, 'servers'>, pickFolder: () => Promise<string | null>) {
  const known = (id: unknown): id is string => isId(id) && data.servers.get(id) !== undefined
  return {
    look: (serverId: unknown, paths: unknown) => (known(serverId) && isItems(paths) ? transfers.look(serverId, paths) : invalid()),
    lookCancel: (serverId: unknown) => void (isId(serverId) && transfers.lookCancel(serverId)),
    start: (serverId: unknown, ticket: unknown, answers: unknown) => (known(serverId) && isNumber(ticket) && isAnswers(answers) ? transfers.start(serverId, ticket, answers) : invalid()),
    checkName: (serverId: unknown, ticket: unknown, key: unknown, name: unknown) =>
      known(serverId) && isNumber(ticket) && isNumber(key) && typeof name === 'string' && name.length <= 1024 ? transfers.checkName(serverId, ticket, key, name) : '요청이 올바르지 않아요',
    list: () => transfers.list(),
    remove: (id: unknown) => void (isNumber(id) && transfers.remove(id)),
    cancel: (id: unknown) => void (isNumber(id) && transfers.cancel(id)),
    cancelAll: (serverId: unknown) => void (isId(serverId) && transfers.cancelAll(serverId)),
    clearDone: (serverId: unknown) => void (isId(serverId) && transfers.clearDone(serverId)),
    reveal: (id: unknown) => (isNumber(id) ? transfers.reveal(id) : invalid()),
    // 화면이 보낸 것은 보지 않는다. 폴더는 main이 띄운 창에서만 온다
    pickFolder: () => pickFolder()
  }
}

/** ipcMain에 올리는 모양 */
export function transferChannels(transfers: Handled, data: Pick<DataService, 'servers'>, pickFolder: () => Promise<string | null>) {
  const h = createTransferHandlers(transfers, data, pickFolder)
  return { [INVOKE.transfersLook]: h.look, [INVOKE.transfersLookCancel]: h.lookCancel, [INVOKE.transfersStart]: h.start, [INVOKE.transfersCheckName]: h.checkName, [INVOKE.transfersList]: h.list, [INVOKE.transfersRemove]: h.remove, [INVOKE.transfersCancel]: h.cancel, [INVOKE.transfersCancelAll]: h.cancelAll, [INVOKE.transfersClearDone]: h.clearDone, [INVOKE.transfersReveal]: h.reveal, [INVOKE.transfersPickFolder]: h.pickFolder } satisfies Record<string, (...args: unknown[]) => unknown>
}

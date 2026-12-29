// 화면이 전송에 보낸 값을 여기서 모두 검사한다. 이 PC의 경로는 preload가 File에서 꺼낸 것(lookUpload)과
// main의 고르기 창(pickUpload)에서만 온다. Electron을 가져오지 않는다
import { basename, isAbsolute } from 'node:path'
import { INVOKE } from '../../shared/bridge/bridge'
import type { NameAnswer } from '../../shared/models/transfer'
import { fail } from '../../shared/rules/serverRules'
import { fileSelectionMax, textMaxChars } from '../../shared/config/limits'
import { isCleanPath } from '../../shared/rules/path'
import { transferMaxEntries } from '../config/transfer'
import type { Transfers } from '../ssh/transfer/transfers'
import type { DataService } from '../store/dataService'
import { isId } from './validate'

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')
const isItems = (paths: unknown): paths is string[] => Array.isArray(paths) && paths.length > 0 && paths.length <= fileSelectionMax && paths.every((path) => isCleanPath(path) && path !== '/')
/** 이 PC의 절대 경로. 맨 위(/, C:\)는 올리지 않는다 */
const isLocal = (paths: unknown): paths is string[] =>
  Array.isArray(paths) && paths.length > 0 && paths.length <= fileSelectionMax && paths.every((path) => typeof path === 'string' && path.length <= textMaxChars && !path.includes('\0') && isAbsolute(path) && basename(path) !== '')
const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

const isAnswer = (value: unknown): value is NameAnswer => {
  if (typeof value !== 'object' || value === null) return false
  const { key, do: what, name } = value as Record<string, unknown>
  if (!isNumber(key)) return false
  // 이름의 규칙은 plan.ts가 본다
  return what === 'overwrite' || what === 'skip' || what === 'merge' || (what === 'rename' && typeof name === 'string' && name.length <= 1024)
}
const isAnswers = (value: unknown): value is NameAnswer[] => Array.isArray(value) && value.length <= transferMaxEntries && value.every(isAnswer)

type Handled = Pick<Transfers, 'look' | 'lookUpload' | 'lookCancel' | 'start' | 'checkName' | 'list' | 'cancel' | 'remove' | 'cancelAll' | 'clearDone' | 'reveal' | 'resume' | 'resumeAll' | 'takeRestored' | 'picking' | 'lookAsAdmin'>

/** 올릴 것을 고르는 창. 그만두면 null */
export type PickFiles = (what: 'file' | 'folder') => Promise<string[] | null>

export function createTransferHandlers(transfers: Handled, data: Pick<DataService, 'servers'>, pickFolder: () => Promise<string | null>, pickFiles: PickFiles, picked: (serverId: string) => void = () => {}) {
  const known = (id: unknown): id is string => isId(id) && data.servers.get(id) !== undefined
  return {
    look: (serverId: unknown, paths: unknown) => (known(serverId) && isItems(paths) ? transfers.look(serverId, paths) : invalid()),
    lookUpload: (serverId: unknown, folder: unknown, paths: unknown) => (known(serverId) && isCleanPath(folder) && isLocal(paths) ? transfers.lookUpload(serverId, folder, paths) : invalid()),
    async pickUpload(serverId: unknown, folder: unknown, what: unknown) {
      // 창을 띄우기 전에 본다
      if (!known(serverId) || !isCleanPath(folder) || (what !== 'file' && what !== 'folder')) return invalid()
      // 창에서 고르는 동안에도 끝나면 끄려는 기다림이 기다린다
      const chosen = transfers.picking(serverId)
      try {
        const paths = await pickFiles(what)
        if (!paths?.length) return null
        picked(serverId)
        // 살펴보기가 세기 시작한 뒤에 놓는다
        return isLocal(paths) ? transfers.lookUpload(serverId, folder, paths) : fail('invalid-request', `한 번에 ${fileSelectionMax}개까지 올릴 수 있어요`)
      } finally {
        chosen()
      }
    },
    lookCancel: (serverId: unknown) => void (isId(serverId) && transfers.lookCancel(serverId)),
    start: (serverId: unknown, ticket: unknown, answers: unknown) => (known(serverId) && isNumber(ticket) && isAnswers(answers) ? transfers.start(serverId, ticket, answers) : invalid()),
    checkName: (serverId: unknown, ticket: unknown, key: unknown, name: unknown) =>
      known(serverId) && isNumber(ticket) && isNumber(key) && typeof name === 'string' && name.length <= 1024 ? transfers.checkName(serverId, ticket, key, name) : '요청이 올바르지 않아요',
    list: () => transfers.list(),
    remove: (id: unknown) => void (isNumber(id) && transfers.remove(id)),
    cancel: (id: unknown) => void (isNumber(id) && transfers.cancel(id)),
    cancelAll: (serverId: unknown) => void (isId(serverId) && transfers.cancelAll(serverId)),
    resume: (id: unknown, answer: unknown, count: unknown, asAdmin?: unknown) => {
      if (!isNumber(id)) return invalid()
      const admin = asAdmin === true ? ([true] as const) : ([] as const)
      if (answer === undefined || answer === null) return admin.length ? transfers.resume(id, undefined, undefined, true) : transfers.resume(id)
      // 답에는 보고 답한 물음의 수가 있어야 한다
      return (answer === 'source' || answer === 'target') && isNumber(count) ? transfers.resume(id, answer, count, ...admin) : invalid()
    },
    lookAsAdmin: (serverId: unknown, asked: unknown) => (known(serverId) && typeof asked === 'number' ? transfers.lookAsAdmin(serverId, asked) : invalid()),
    takeRestored: () => transfers.takeRestored(),
    resumeAll: (serverId: unknown) => void (known(serverId) && transfers.resumeAll(serverId)),
    clearDone: (serverId: unknown) => void (isId(serverId) && transfers.clearDone(serverId)),
    reveal: (id: unknown) => (isNumber(id) ? transfers.reveal(id) : invalid()),
    // 화면이 보낸 것은 보지 않는다. 폴더는 main이 띄운 창에서만 온다
    pickFolder: () => pickFolder()
  }
}

/** ipcMain에 올리는 모양 */
export function transferChannels(transfers: Handled, data: Pick<DataService, 'servers'>, pickFolder: () => Promise<string | null>, pickFiles: PickFiles, picked?: (serverId: string) => void) {
  const h = createTransferHandlers(transfers, data, pickFolder, pickFiles, picked)
  return { [INVOKE.transfersLook]: h.look, [INVOKE.transfersLookUpload]: h.lookUpload, [INVOKE.transfersPickUpload]: h.pickUpload, [INVOKE.transfersLookCancel]: h.lookCancel, [INVOKE.transfersStart]: h.start, [INVOKE.transfersCheckName]: h.checkName, [INVOKE.transfersList]: h.list, [INVOKE.transfersTakeRestored]: h.takeRestored, [INVOKE.transfersRemove]: h.remove, [INVOKE.transfersCancel]: h.cancel, [INVOKE.transfersCancelAll]: h.cancelAll, [INVOKE.transfersResume]: h.resume, [INVOKE.transfersLookAsAdmin]: h.lookAsAdmin, [INVOKE.transfersResumeAll]: h.resumeAll, [INVOKE.transfersClearDone]: h.clearDone, [INVOKE.transfersReveal]: h.reveal, [INVOKE.transfersPickFolder]: h.pickFolder } satisfies Record<string, (...args: unknown[]) => unknown>
}

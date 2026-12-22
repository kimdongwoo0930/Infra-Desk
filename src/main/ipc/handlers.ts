// 채널마다 하는 일. 받은 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { INVOKE, type InvokeChannel } from '../../shared/bridge'
import type { Problem } from '../../shared/models/app'
import type { Result } from '../../shared/models/result'
import { fail } from '../../shared/serverRules'
import type { DataService } from '../store/dataService'
import { whole } from '../store/parse'
import { isId, isText, parseDraft, parseKeyInput } from './validate'

export interface HandlerDeps {
  data: DataService
  /** 파일 고르는 창. 취소하면 null */
  pickKeyFile: () => Promise<string | null>
  takeProblems: () => Problem[]
  /** 데이터 폴더를 연다. 실패하면 이유 */
  openDataFolder: () => Promise<string>
  /** 서버·그룹·키 목록이 바뀌었다 */
  dataChanged: () => void
  settingsChanged: () => void
}

export type Handlers = Record<InvokeChannel, (...args: unknown[]) => unknown>

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')

export function createHandlers({ data, pickKeyFile, takeProblems, openDataFolder, dataChanged, settingsChanged }: HandlerDeps): Handlers {
  /** 저장에 성공했으면 화면에 다시 읽으라고 알린다 */
  const changed = async <T>(work: Promise<Result<T>>): Promise<Result<T>> => {
    const result = await work
    if (result.ok) dataChanged()
    return result
  }

  return {
    [INVOKE.settingsGet]: () => data.settings.get(),
    [INVOKE.settingsUpdate]: async (patch) => {
      const before = JSON.stringify(data.settings.get())
      const next = await data.settings.update(patch)
      if (JSON.stringify(next) !== before) settingsChanged()
      return next
    },
    [INVOKE.settingsImportLegacy]: async (text) => {
      if (typeof text !== 'string') return false
      const before = JSON.stringify(data.settings.get())
      const consumed = await data.settings.importLegacy(text)
      if (JSON.stringify(data.settings.get()) !== before) settingsChanged()
      return consumed
    },

    [INVOKE.serversList]: () => data.servers.list(),
    [INVOKE.serversSave]: (value) => {
      const draft = parseDraft(value)
      return draft ? changed(data.servers.save(draft)) : invalid()
    },
    [INVOKE.serversMove]: (id, groupId, order) =>
      isId(id) && isId(groupId) && whole(order) !== null
        ? changed(data.servers.move(id, groupId, order as number))
        : invalid(),
    [INVOKE.serversRemove]: (id) => (isId(id) ? changed(data.servers.remove(id)) : invalid()),

    [INVOKE.groupsList]: () => data.groups.list(),
    [INVOKE.groupsCreate]: (name) => (isText(name) ? changed(data.groups.create(name)) : invalid()),
    [INVOKE.groupsRename]: (id, name) =>
      isId(id) && isText(name) ? changed(data.groups.rename(id, name)) : invalid(),
    [INVOKE.groupsRemove]: (id) => (isId(id) ? changed(data.groups.remove(id)) : invalid()),
    [INVOKE.groupsSetCollapsed]: (id, collapsed) =>
      isId(id) && typeof collapsed === 'boolean' ? changed(data.groups.setCollapsed(id, collapsed)) : invalid(),

    [INVOKE.keysList]: () => data.keys.list(),
    [INVOKE.keysInspect]: (path) => (isText(path) ? data.keys.inspect(path) : invalid()),
    [INVOKE.keysAdd]: (value) => {
      const input = parseKeyInput(value)
      return input ? changed(data.keys.add(input)) : invalid()
    },
    [INVOKE.keysPickFile]: () => pickKeyFile(),

    [INVOKE.dataUsage]: () => data.usage(),
    // 일부만 지워도 화면이 다시 세어야 한다
    [INVOKE.dataClearSecrets]: async () => {
      const result = await data.clearSecrets()
      dataChanged()
      return result
    },
    // 화면이 보낸 값은 보지 않는다
    [INVOKE.dataOpenFolder]: async () => {
      const error = await openDataFolder()
      return error ? fail('open-failed', error) : { ok: true, value: undefined }
    },
    [INVOKE.problemsTake]: () => takeProblems()
  }
}

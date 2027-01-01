// 채널마다 하는 일. 받은 값을 여기서 모두 검사한다. Electron을 가져오지 않는다
import { DEFAULT_SETTINGS } from '../../shared/config/settings'
import { INVOKE, type InvokeChannel } from '../../shared/bridge/bridge'
import type { Problem } from '../../shared/models/app'
import type { SshConfigList, TailscaleList } from '../../shared/models/importFrom'
import type { createTailscaleOpener } from '../importFrom/tailscale/open'
import { forScreen } from '../importFrom/sshConfig/forScreen'
import type { Offered } from '../importFrom/offered'
import type { CommandLog } from '../log/commandLog'
import type { Result } from '../../shared/models/result'
import { fail } from '../../shared/rules/serverRules'
import type { CheckService } from '../ssh/check/service'
import type { Pool } from '../ssh/pool/pool'
import { isFingerprint } from '../ssh/trust/hostKey'
import type { DataService } from '../store/dataService'
import { whole } from '../store/parse'
import { isId, isText, parseDraft, parseKeyInput } from './validate'
import { secretMaxChars } from '../../shared/config/limits'

export interface HandlerDeps {
  data: DataService
  checks: CheckService
  pool: Pool
  log: Pick<CommandLog, 'count'>
  /** ~/.ssh/config를 읽는다 */
  readSshConfig: () => Promise<Result<SshConfigList>>
  /** 한 번에 하나만 돈다. 결과는 어디에도 남기지 않는다 */
  readTailscale: () => Promise<TailscaleList>
  tailscale: ReturnType<typeof createTailscaleOpener>
  /** 화면에 보여준 경로를 적는 곳. 확인 서비스와 같은 것 */
  offered: Offered
  /** 파일 고르는 창. 취소하면 null */
  pickKeyFile: () => Promise<string | null>
  takeProblems: () => Problem[]
  /** 데이터 폴더를 연다. 실패하면 이유 */
  openDataFolder: () => Promise<string>
  /** 서버·그룹·키 목록이 바뀌었다 */
  dataChanged: () => void
  settingsChanged: () => void
  /** 모니터링 기록 */
  monitoring?: {
    usage: () => Promise<number>
    clear: () => Promise<void>
    /** 목록에서 지운 서버 */
    removed: (id: string) => Promise<void>
  }
  /** 서버를 목록에서 지우기 직전에 */
  /** 끝난 것을 확인하지 못한 터미널이 있으면 true */
  beforeServerRemoved?: (id: string) => Promise<boolean>
}

/** 터미널 채널은 terminalHandlers.ts, 화면 채널은 screenHandlers.ts, 파일 채널은 fileHandlers.ts, 전송은 transferHandlers.ts, 끄기는 quit/channels.ts가 맡는다 */
export type Handlers = Record<Exclude<InvokeChannel, `overview:${string}` | `monitoring:${string}` | `containers:${string}` | `terminal:${string}` | `screen:${string}` | `files:${string}` | `transfers:${string}` | `quit:${string}`>, (...args: unknown[]) => unknown>

const invalid = () => fail('invalid-request', '요청이 올바르지 않아요')

/** 화면이 보낸 설정에서 받는 폴더를 뺀다. 되돌리기(기본값 그대로)만 지난다 */
function withoutDownloadDir(patch: unknown): unknown {
  if (typeof patch !== 'object' || patch === null) return patch
  const { files } = patch as { files?: unknown }
  if (typeof files !== 'object' || files === null) return patch
  const { downloadDir, ...rest } = files as Record<string, unknown>
  if (downloadDir === DEFAULT_SETTINGS.files.downloadDir) return patch
  return { ...patch, files: rest }
}

/** owner는 요청을 보낸 창. 확인은 시작한 창만 다룬다 */
export function createHandlers({ data, checks, pool, log, readSshConfig, readTailscale, tailscale, offered, pickKeyFile, takeProblems, openDataFolder, dataChanged, settingsChanged, beforeServerRemoved, monitoring }: HandlerDeps): (owner: number) => Handlers {
  /** 저장에 성공했으면 화면에 다시 읽으라고 알린다 */
  const changed = async <T>(work: Promise<Result<T>>): Promise<Result<T>> => {
    const result = await work
    if (result.ok) {
      checks.serversChanged()
      dataChanged()
    }
    return result
  }

  /** 창마다 도는 읽기. 하나만 돌린다 */
  const reading = new Map<number, { era: number; result: Promise<Result<SshConfigList>> }>()
  async function readFor(owner: number): Promise<Result<SshConfigList>> {
    const remember = offered.opener(owner)
    const read = await readSshConfig()
    if (!read.ok) return read
    const list = forScreen(read.value)
    remember(list)
    return { ok: true, value: list }
  }

  return (owner) => ({
    [INVOKE.settingsGet]: () => data.settings.get(),
    [INVOKE.settingsUpdate]: async (patch) => {
      const before = JSON.stringify(data.settings.get())
      // 받는 폴더는 main이 띄운 폴더 고르기로만 바뀐다(transferHandlers.ts)
      const next = await data.settings.update(withoutDownloadDir(patch))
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
    [INVOKE.serversSave]: (value, checkId) => {
      const draft = parseDraft(value)
      return draft && (checkId === undefined || isId(checkId)) ? changed(checks.save(owner, draft, checkId)) : invalid()
    },
    [INVOKE.serversUpdate]: (id, value, checkId) => {
      const draft = parseDraft(value)
      return isId(id) && draft && (checkId === undefined || isId(checkId)) ? changed(checks.update(owner, id, draft, checkId)) : invalid()
    },
    [INVOKE.serversStatuses]: () => pool.statuses(),
    [INVOKE.serversInfos]: () => pool.infos(),
    [INVOKE.serversRecheck]: (id) => (isId(id) ? pool.recheck(id) : invalid()),

    [INVOKE.checkStart]: (value) => {
      const draft = parseDraft(value)
      return draft ? checks.start(owner, draft) : invalid()
    },
    [INVOKE.checkStartSaved]: (serverId, askPassword) =>
      // true가 아니면 저장한 비밀번호를 쓴다
      isId(serverId) ? checks.startSaved(owner, serverId, askPassword === true) : invalid(),
    [INVOKE.checkStartEdit]: (serverId, value) => {
      const draft = parseDraft(value)
      return isId(serverId) && draft ? checks.startEdit(owner, serverId, draft) : invalid()
    },
    [INVOKE.checkTrust]: (id) => (isId(id) ? checks.trust(owner, id) : invalid()),
    [INVOKE.checkAnswer]: (id, value, remember) =>
      isId(id) && isText(value, secretMaxChars) && typeof remember === 'boolean' ? checks.answer(owner, id, value, remember) : invalid(),
    [INVOKE.checkOpenLogin]: (id) => (isId(id) ? checks.openLogin(owner, id) : invalid()),
    [INVOKE.checkTrustChangedKey]: (id, fingerprint) =>
      isId(id) && typeof fingerprint === 'string' && isFingerprint(fingerprint)
        ? checks.trustChangedKey(owner, id, fingerprint)
        : invalid(),
    [INVOKE.checkCancel]: (id) => (isId(id) ? checks.cancel(owner, id) : invalid()),
    [INVOKE.serversMove]: (id, groupId, order) =>
      isId(id) && isId(groupId) && whole(order) !== null
        ? changed(data.servers.move(id, groupId, order as number))
        : invalid(),
    [INVOKE.serversRemove]: async (id) => {
      if (!isId(id)) return invalid()
      // 끝내다 실패해도 지운다. 남았을 수 있다고 알린다
      const terminalsMayRemain = (await beforeServerRemoved?.(id).catch(() => true)) ?? false
      const result = await changed(data.servers.remove(id))
      if (result.ok) await monitoring?.removed(id)
      return result.ok ? { ok: true, value: { terminalsMayRemain } } : result
    },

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
      return input ? changed(data.keys.add(input, owner)) : invalid()
    },
    [INVOKE.keysCancelAdd]: () => data.keys.cancelAdd(owner),
    [INVOKE.keysPickFile]: () => pickKeyFile(),
    [INVOKE.keysRename]: (id, name) => (isId(id) && isText(name) ? changed(data.keys.rename(id, name)) : invalid()),
    [INVOKE.keysRemove]: (id) => (isId(id) ? changed(data.keys.remove(id)) : invalid()),

    [INVOKE.dataUsage]: async () => ({ ...data.usage(), commandCount: await log.count(), ...(monitoring && { monitoringBytes: await monitoring.usage() }) }),
    [INVOKE.dataClearMonitoring]: async () => {
      try {
        await monitoring?.clear()
      } catch {
        return fail('write-failed', '모니터링 기록을 다 지우지 못했어요')
      }
      return { ok: true, value: undefined }
    },
    // 일부만 지워도 화면이 다시 세어야 한다
    [INVOKE.dataClearSecrets]: async () => {
      const result = await data.clearSecrets()
      checks.forgetRemembered()
      dataChanged()
      return result
    },
    // 화면이 보낸 값은 보지 않는다
    [INVOKE.dataOpenFolder]: async () => {
      const error = await openDataFolder()
      return error ? fail('open-failed', error) : { ok: true, value: undefined }
    },
    [INVOKE.problemsTake]: () => takeProblems(),
    // 화면이 보낸 값은 보지 않는다
    [INVOKE.importSshConfig]: () => {
      // 새로 고치기 전의 읽기는 새 화면에 주지 않는다. 그 결과는 적히지 않았다
      const era = offered.era(owner)
      let running = reading.get(owner)
      if (running?.era !== era) {
        const mine = { era, result: readFor(owner).finally(() => reading.get(owner) === mine && reading.delete(owner)) }
        reading.set(owner, (running = mine))
      }
      return running.result
    },
    // 아래 셋도 화면이 보낸 값은 보지 않는다
    [INVOKE.importTailscale]: () => readTailscale(),
    [INVOKE.tailscaleOpener]: () => tailscale.kind(),
    [INVOKE.tailscaleOpen]: () => tailscale.open()
  })
}

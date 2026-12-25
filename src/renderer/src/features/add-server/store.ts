// 서버 추가 탭의 입력과 결과. 탭을 닫거나 저장할 때까지 앱이 켜진 동안 기억한다.
// 연결 확인은 여기서 돌려서 다른 화면으로 가도 계속된다. 비밀번호는 메모리에만 둔다
import { create } from 'zustand'
import type {
  BlockReason,
  ConnectionCheck,
  DraftAuth,
  HostKey,
  Server,
  ServerDraft,
  SshConfigHost,
  TailscaleState,
  Unsubscribe
} from '../../../../shared/models'
import { api, features } from '../../api'
import { recoverFocus } from '../../lib/focus'
import { useData, whenData } from '../../stores/data'
import { closeNotices, notify, shortName } from '../../stores/notices'
import { addServerHooks, markFresh, selectServer, useUi, type AddMethod } from '../../stores/ui'
import { seedServerCheck } from '../check/store'
import { failureText } from '../check/text'
import { batchCheckConcurrency } from '../../config/lists'
import { nameMaxChars, portMax, portMin } from '../../../../shared/config/limits'

export type AuthKind = 'key' | 'agent' | 'password' | 'tailscale-ssh'
export type Field = 'name' | 'group' | 'host' | 'port' | 'user' | 'method' | 'password' | 'key'

export interface Manual {
  name: string
  host: string
  port: string
  user: string
  authKind: AuthKind
  keyId: string
  password: string
  errors: Partial<Record<Field, string>>
  /** 입력 대신 확인 화면이 보인다 */
  checking: boolean
  check: ConnectionCheck | null
  saving: boolean
  /** 확인한 화면에서 저장이 거절된 까닭. 고칠 칸이 따로 없는 것 */
  saveError: { code: string; message: string } | null
  /** 입력으로 돌아갈 때 포커스를 둘 칸 */
  focus: Field | null
}

export interface BatchItem {
  name: string
  draft: ServerDraft
  /** 꺼진 기기. 확인하지 않고 저장한다 */
  offline: boolean
  state: 'waiting' | 'running' | 'needs-trust' | 'trusted' | 'saved' | 'failed'
  /** 지금 몇 번째 단계인지 */
  step: number
  title: string
  detail: string
  checkId?: string
  hostKey?: HostKey
  /** 실패했지만 확인 없이 저장할 수 있다 */
  savable: boolean
}

export interface Batch {
  id: number
  items: BatchItem[]
  notified: boolean
  /** 안 보는 동안 지문이 필요하다고 알렸는지 */
  asked: boolean
}

export type ImportMethod = Exclude<AddMethod, 'manual'>

export interface TailscaleForm {
  /** null이면 아직 목록을 못 받아서 미리 고르지 않았다 */
  selected: string[] | null
  users: Record<string, string>
  /** 키 id, 'agent', 'password' */
  auths: Record<string, string>
  passwords: Record<string, string>
  errors: Record<string, { user?: string; password?: string }>
  showMobile: boolean
  state: TailscaleState | null
  batch: Batch | null
}

export interface SshForm {
  hosts: SshConfigHost[] | null
  /** 읽지 못한 이유 */
  error: string | null
  loading: boolean
  selected: string[] | null
  batch: Batch | null
}

interface AddState {
  method: AddMethod
  groupIds: Record<AddMethod, string | null>
  manual: Manual
  ssh: SshForm
  tailscale: TailscaleForm
  /** 탭을 열었으니 첫 칸에 포커스를 둔다 */
  grab: boolean
}

const emptyManual = (): Manual => ({
  name: '',
  host: '',
  port: '22',
  user: '',
  authKind: 'key',
  keyId: '',
  password: '',
  errors: {},
  checking: false,
  check: null,
  saving: false,
  saveError: null,
  focus: null
})

const initial = (): AddState => ({
  method: 'manual',
  grab: false,
  groupIds: { manual: null, ssh: null, tailscale: null },
  manual: emptyManual(),
  ssh: { hosts: null, error: null, loading: false, selected: null, batch: null },
  tailscale: { selected: null, users: {}, auths: {}, passwords: {}, errors: {}, showMobile: false, state: null, batch: null }
})

export const useAdd = create<AddState>()(initial)

export const patchManual = (patch: Partial<Manual>): void => useAdd.setState((s) => ({ manual: { ...s.manual, ...patch } }))
export const patchSsh = (patch: Partial<SshForm>): void => useAdd.setState((s) => ({ ssh: { ...s.ssh, ...patch } }))
export const patchTailscale = (patch: Partial<TailscaleForm>): void =>
  useAdd.setState((s) => ({ tailscale: { ...s.tailscale, ...patch } }))

export function setMethod(method: AddMethod): void {
  useAdd.setState({ method })
}

export function setGroup(method: AddMethod, id: string): void {
  useAdd.setState((s) => ({ groupIds: { ...s.groupIds, [method]: id } }))
}

/** 고른 그룹이 없거나 지워졌으면 기본 그룹 */
export function groupOf(id: string | null): string {
  const { groups } = useData.getState()
  return (groups.find((g) => g.id === id) ?? groups.find((g) => g.isDefault))?.id ?? ''
}

const groupName = (id: string): string => useData.getState().groups.find((g) => g.id === id)?.name ?? ''

const viewing = (method: AddMethod): boolean =>
  useUi.getState().view.kind === 'add-server' && useAdd.getState().method === method

/** 전에 신뢰한 키와 다른 것을 본 주소. 탭을 닫아도 앱이 켜진 동안 기억한다 */
const blocked = new Map<string, BlockReason>()
const addressKey = (host: string, port: number): string => `${host.trim().toLowerCase()}:${port}`
export const blockedReason = (host: string, port: string): BlockReason | undefined => blocked.get(addressKey(host, Number(port.trim())))
export const isBlocked = (host: string, port: string): boolean => blocked.has(addressKey(host, Number(port.trim())))

/** 넣을 그룹이 그사이 없어졌으면 기본 그룹으로 */
const withGroup = (draft: ServerDraft): ServerDraft => ({ ...draft, groupId: groupOf(draft.groupId) })

export const nameTaken = (name: string): boolean =>
  useData.getState().servers.some((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase())

// ── 직접 입력 ──────────────────────────────────────────────

/** 지금 입력으로 만든 초안. 키를 고른 적이 없으면 첫 키 */
export function manualDraft(): ServerDraft {
  const { manual, groupIds } = useAdd.getState()
  const auth: DraftAuth =
    manual.authKind === 'key'
      ? { kind: 'key', keyId: selectedKey(manual.keyId) }
      : manual.authKind === 'password'
        ? { kind: 'password', saved: false }
        : { kind: manual.authKind }
  return {
    name: manual.name.trim(),
    groupId: groupOf(groupIds.manual),
    host: manual.host.trim(),
    port: Number(manual.port.trim()),
    user: manual.user.trim(),
    auth,
    source: 'manual',
    ...(manual.authKind === 'password' && { password: manual.password })
  }
}

export function selectedKey(keyId: string): string {
  const { keys } = useData.getState()
  return (keys.find((k) => k.id === keyId) ?? keys[0])?.id ?? ''
}

const FIELD_ORDER: Field[] = ['name', 'group', 'host', 'port', 'user', 'method', 'password', 'key']

function validate(): Manual['errors'] {
  const { manual } = useAdd.getState()
  const errors: Manual['errors'] = {}
  const name = manual.name.trim()
  if (!name) errors.name = '서버 이름을 넣어주세요'
  else if (name.length > nameMaxChars) errors.name = `이름은 ${nameMaxChars}자까지예요`
  else if (nameTaken(name)) errors.name = '같은 이름의 서버가 있어요'
  for (const [field, label] of [['host', '주소를'], ['user', '사용자를']] as const) {
    const value = manual[field].trim()
    if (!value) errors[field] = `${label} 넣어주세요`
    else if (/\s/.test(value)) errors[field] = '빈칸 없이 넣어주세요'
  }
  const port = manual.port.trim()
  if (!/^\d+$/.test(port) || Number(port) < portMin || Number(port) > portMax) errors.port = '1~65535 사이 숫자를 넣어주세요'
  if (manual.authKind === 'password' && !manual.password) errors.password = '비밀번호를 넣어주세요'
  if (manual.authKind === 'key' && !selectedKey(manual.keyId)) errors.key = '키를 추가해 주세요'
  return errors
}

const firstError = (errors: Manual['errors']): Field | null => FIELD_ORDER.find((f) => errors[f]) ?? null

let stopManual: Unsubscribe | null = null
/** 확인을 취소하거나 탭을 닫으면 올라가서, 늦게 온 답을 버린다 */
let manualRun = 0
/** 확인을 시작할 때의 입력. 그사이 그룹을 바꿔도 화면에 적힌 대로 저장한다 */
let checkedDraft: ServerDraft | null = null

/** 진행 중인 확인을 끝낸다 */
function dropCheck(): void {
  manualRun++
  checkedDraft = null
  stopManual?.()
  stopManual = null
  const id = useAdd.getState().manual.check?.id
  if (id) void api.check.cancel(id)
  closeNotices('trust:manual')
}

/** 입력으로 돌아간다. 적던 값은 그대로 */
export function editInput(focus: Field | null = null): void {
  dropCheck()
  patchManual({ checking: false, check: null, saveError: null, focus: focus ?? 'name' })
}

export async function startCheck(): Promise<void> {
  const { manual } = useAdd.getState()
  if (manual.saving || !features.connectionCheck) return
  if (!manual.checking) {
    const errors = validate()
    if (firstError(errors)) return patchManual({ errors, focus: firstError(errors) })
  }
  dropCheck()
  const run = manualRun
  patchManual({ errors: {}, checking: true, check: null, saveError: null, focus: null })
  const draft = manualDraft()
  checkedDraft = draft
  const started = await api.check.start(draft)
  if (run !== manualRun) return void (started.ok && api.check.cancel(started.value))
  if (!started.ok) {
    const field = ERROR_FIELDS[started.code] ?? 'name'
    return patchManual({ checking: false, errors: { [field]: started.message }, focus: field })
  }
  const id = started.value
  let asked = false
  stopManual = api.check.watch(id, (check) => {
    if (run !== manualRun) return
    patchManual({ check })
    const reason = check.steps.find((s) => s.blocked)?.blocked
    if (reason) blocked.set(addressKey(draft.host, draft.port), reason)
    // 다시 확인해 지문이 통과했으면 막을 까닭이 없어졌다
    else if (check.steps.some((s) => s.id === 'host-key' && s.state === 'ok')) blocked.delete(addressKey(draft.host, draft.port))
    if (check.result === 'needs-trust' && !asked && !viewing('manual')) {
      asked = true
      askTrust('trust:manual', draft.name)
    }
    if (check.result === 'ok') void saveManual(check.id)
    // 개발 메뉴로 상태를 통째로 바꾼 경우
    if (check.result === 'cancelled') editInput()
  })
}

export function trustHost(checkId: string): void {
  closeNotices('trust:manual')
  void api.check.trustHostKey(checkId)
}

const ERROR_FIELDS: Record<string, Field> = {
  'invalid-name': 'name',
  'duplicate-name': 'name',
  'invalid-host': 'host',
  'invalid-port': 'port',
  'invalid-user': 'user',
  'invalid-group': 'group',
  'invalid-password': 'password',
  'no-encryption': 'password',
  'invalid-key': 'key'
}

/** checkId가 없으면 "확인 없이 저장" */
export async function saveManual(checkId?: string): Promise<void> {
  if (useAdd.getState().manual.saving) return
  const { manual } = useAdd.getState()
  if (!checkId && isBlocked(manual.host, manual.port)) return
  if (!checkId && !useAdd.getState().manual.checking) {
    const errors = validate()
    if (firstError(errors)) return patchManual({ errors, focus: firstError(errors) })
  }
  const passed = Boolean(checkId) && manual.check?.result === 'ok'
  const draft = (checkId && checkedDraft) || manualDraft()
  patchManual({ saving: true, saveError: null })
  // 저장한 뒤에는 확인 화면을 지우므로 먼저 챙긴다
  const finishedCheck = checkId ? manual.check : null
  const result = await api.servers.save(withGroup(draft), checkId)
  if (!result.ok) {
    const field = ERROR_FIELDS[result.code]
    // 고칠 칸이 없는 거절(오래된 확인 등)은 확인 화면에서 말한다
    if (!field && checkId) return patchManual({ saving: false, saveError: { code: result.code, message: result.message } })
    dropCheck()
    patchManual({ saving: false, checking: false, check: null, errors: { [field ?? 'name']: result.message }, focus: field ?? 'name' })
    return
  }
  const onScreen = viewing('manual')
  dropCheck()
  if (finishedCheck) seedServerCheck(result.value.id, finishedCheck)
  useAdd.setState((s) => ({ manual: emptyManual(), groupIds: { ...s.groupIds, manual: null } }))
  await added(result.value, onScreen, passed ? `${groupName(result.value.groupId)} 그룹에 넣었어요 · 연결 확인 5단계 통과` : finishedCheck?.result === 'failed' ? '연결 확인은 통과하지 못했어요' : '연결은 확인하지 않았어요')
}

/** 저장한 뒤. 서버 추가를 보고 있었을 때만 새 서버의 개요로 간다. 설정을 열어 뒀으면 나갈 때 간다 */
async function added(server: Server, onScreen: boolean, body: string): Promise<void> {
  markFresh(server.id)
  await whenData((d) => d.servers.some((s) => s.id === server.id))
  const { view, beforeSettings } = useUi.getState()
  const expand = (): void => useUi.setState((s) => ({ collapsed: { ...s.collapsed, [server.groupId]: false } }))
  if (onScreen && view.kind === 'add-server') {
    expand()
    selectServer(server.id, 'overview')
    recoverFocus()
  } else if (view.kind === 'settings' && beforeSettings.kind === 'add-server' && useAdd.getState().method === 'manual') {
    expand()
    useUi.setState({ beforeSettings: { kind: 'server', serverId: server.id } })
  }
  // 화면을 옮기면 성공 알림이 닫히니 옮긴 다음에 띄운다
  notify({ tag: `added:${server.id}`, tone: 'success', title: `${shortName(server.name)} 서버를 추가했어요`, body })
}

const trustTag = (method: ImportMethod, name: string): string => `trust:${method}:${name}`

const askTrust = (tag: string, name: string): void =>
  notify({ tag, tone: 'warning', title: '지문 확인이 필요해요', body: `${shortName(name)} 서버의 지문을 확인하면 이어서 진행해요` })

// ── 여러 대 ────────────────────────────────────────────────

export const STEP_MARKS = ['①', '②', '③', '④', '⑤']

const watchers = new Map<string, Unsubscribe>()
let batchId = 0

const batchOf = (method: ImportMethod): Batch | null => useAdd.getState()[method].batch

function patchBatch(method: ImportMethod, patch: Partial<Batch>): void {
  useAdd.setState((s) => {
    const batch = s[method].batch
    return batch ? { [method]: { ...s[method], batch: { ...batch, ...patch } } } : {}
  })
}

/** 그사이 버린 묶음이면 아무것도 하지 않는다 */
function patchItem(method: ImportMethod, id: number, name: string, patch: Partial<BatchItem>): void {
  const batch = batchOf(method)
  if (batch?.id !== id) return
  patchBatch(method, { items: batch.items.map((item) => (item.name === name ? { ...item, ...patch } : item)) })
  pump(method)
}

export const isDone = (item: BatchItem): boolean => item.state === 'saved' || item.state === 'failed'

/** 자리가 나는 대로 다음 서버를 확인한다. 지문을 기다리는 서버는 자리를 차지하지 않는다 */
function pump(method: ImportMethod): void {
  const batch = batchOf(method)
  if (!batch) return
  let running = batch.items.filter((item) => item.state === 'running').length
  for (const item of batch.items) {
    if (running >= batchCheckConcurrency) break
    if (item.state === 'trusted' && item.checkId) {
      running++
      markRunning(method, item.name)
      void api.check.trustHostKey(item.checkId)
    } else if (item.state === 'waiting' && !item.offline) {
      running++
      markRunning(method, item.name)
      void checkItem(method, batch.id, item)
    }
  }
  report(method)
}

function markRunning(method: ImportMethod, name: string): void {
  const batch = batchOf(method)
  if (batch) {
    patchBatch(method, { items: batch.items.map((i) => (i.name === name ? { ...i, state: 'running' } : i)) })
  }
}

/** 화면을 안 보고 있을 때 모두 끝나면 한 번 알린다 */
function report(method: ImportMethod): void {
  const batch = batchOf(method)
  if (!batch || batch.notified || !batch.items.every(isDone)) return
  patchBatch(method, { notified: true })
  if (viewing(method)) return
  const saved = batch.items.filter((item) => item.state === 'saved').length
  const failed = batch.items.length - saved
  notify({
    tone: failed ? 'warning' : 'success',
    title: `${batch.items.length}대 확인이 끝났어요`,
    body: [saved ? `${saved}대 저장` : '', failed ? `${failed}대 실패` : ''].filter(Boolean).join(' · ')
  })
}

/** 더 듣지 않는다. 저장할 때 지문을 붙이게 main의 확인은 둔다 */
function ignore(checkId: string | undefined): void {
  if (!checkId) return
  watchers.get(checkId)?.()
  watchers.delete(checkId)
}

function unwatch(checkId: string | undefined): void {
  if (!checkId) return
  ignore(checkId)
  void api.check.cancel(checkId)
}

async function checkItem(method: ImportMethod, id: number, item: BatchItem): Promise<void> {
  const started = await api.check.start(item.draft)
  if (batchOf(method)?.id !== id) return void (started.ok && api.check.cancel(started.value))
  if (!started.ok) {
    return patchItem(method, id, item.name, { state: 'failed', title: '확인하지 못했어요', detail: started.message, savable: true })
  }
  const checkId = started.value
  patchItem(method, id, item.name, { checkId, step: 1 })
  let saving = false
  watchers.set(
    checkId,
    api.check.watch(checkId, (check) => {
      const at = check.steps.findIndex((s) => s.state === 'running' || s.state === 'needs-trust' || s.state === 'failed')
      const step = check.steps[at]
      if (check.result === 'running') {
        if (at >= 0) patchItem(method, id, item.name, { step: at + 1 })
      } else if (check.result === 'needs-trust') {
        const batch = batchOf(method)
        if (batch?.id === id && !batch.asked && !viewing(method)) {
          patchBatch(method, { asked: true })
          askTrust(trustTag(method, item.name), item.name)
        }
        patchItem(method, id, item.name, { state: 'needs-trust', step: at + 1, hostKey: check.hostKey })
      } else if (check.result === 'ok') {
        if (saving) return
        saving = true
        void saveItem(method, id, item.name, checkId, '통과 · 저장했어요')
      } else if (check.result === 'failed' && step) {
        const changed = Boolean(step.blocked)
        if (step.blocked) blocked.set(addressKey(item.draft.host, item.draft.port), step.blocked)
        const text = failureText(step)
        patchItem(method, id, item.name, {
          state: 'failed',
          title: `${STEP_MARKS[at]} ${text.title}`,
          detail: text.detail,
          savable: !changed
        })
        ignore(checkId)
      } else if (check.result === 'cancelled') {
        patchItem(method, id, item.name, { state: 'failed', title: '확인을 취소했어요', detail: '', savable: false })
      }
    })
  )
}

async function saveItem(method: ImportMethod, id: number, name: string, checkId: string | undefined, note: string): Promise<void> {
  const item = batchOf(method)?.items.find((i) => i.name === name)
  if (!item) return
  const result = await api.servers.save(withGroup(item.draft), checkId)
  if (result.ok) markFresh(result.value.id)
  patchItem(
    method,
    id,
    name,
    result.ok
      ? // 저장한 서버의 비밀번호는 바로 지운다
        { state: 'saved', title: note, detail: '', draft: { ...item.draft, password: undefined } }
      : { state: 'failed', title: '저장하지 못했어요', detail: result.message, savable: false }
  )
  unwatch(checkId)
}

export function startBatch(method: ImportMethod, targets: { name: string; draft: ServerDraft; offline?: boolean }[]): void {
  cancelBatch(method)
  const id = ++batchId
  const items: BatchItem[] = targets.map(({ name, draft, offline = false }) => ({
    name,
    draft,
    offline,
    state: 'waiting',
    step: 0,
    title: '',
    detail: '',
    savable: false
  }))
  const batch: Batch = { id, items, notified: false, asked: false }
  if (method === 'ssh') patchSsh({ batch })
  else patchTailscale({ batch })
  for (const item of items) if (item.offline) void saveItem(method, id, item.name, undefined, '"응답 없음"으로 저장했어요')
  pump(method)
}

export function cancelBatch(method: ImportMethod): void {
  for (const item of batchOf(method)?.items ?? []) {
    unwatch(item.checkId)
    closeNotices(trustTag(method, item.name))
  }
  if (method === 'ssh') patchSsh({ batch: null })
  else patchTailscale({ batch: null })
}

export function trustItem(method: ImportMethod, name: string): void {
  closeNotices(trustTag(method, name))
  const batch = batchOf(method)
  if (batch) patchItem(method, batch.id, name, { state: 'trusted' })
}

export function retryItem(method: ImportMethod, name: string): void {
  const batch = batchOf(method)
  if (!batch) return
  unwatch(batch.items.find((i) => i.name === name)?.checkId)
  patchItem(method, batch.id, name, { checkId: undefined, state: 'waiting', step: 0, title: '', detail: '' })
}

export function saveAnyway(method: ImportMethod, name: string): void {
  const batch = batchOf(method)
  if (!batch) return
  // 두 번 눌러도 한 번만 저장되게 바로 상태를 바꾼다
  patchItem(method, batch.id, name, { state: 'running', savable: false })
  const checkId = batch.items.find((i) => i.name === name)?.checkId
  void saveItem(method, batch.id, name, checkId, '확인 없이 저장했어요')
}

// ── 탭 열고 닫기 ───────────────────────────────────────────

addServerHooks.open = (groupId, method) => {
  useAdd.setState((s) => ({
    method: method ?? s.method,
    // "이 그룹에 서버 추가"는 세 방법 모두 그 그룹으로
    groupIds: groupId ? { manual: groupId, ssh: groupId, tailscale: groupId } : s.groupIds,
    grab: true
  }))
}

addServerHooks.close = () => {
  dropCheck()
  cancelBatch('ssh')
  cancelBatch('tailscale')
  useAdd.setState(initial())
}

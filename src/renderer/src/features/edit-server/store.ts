// 편집 탭의 입력과 확인. 서버마다 하나이고 탭을 닫거나 저장할 때까지 기억한다. 비밀번호는 메모리에만 둔다
import { create } from 'zustand'
import type { ConnectionCheck, Server, ServerDraft, Unsubscribe } from '../../../../shared/models'
import { api, features } from '../../api'
import { useData, whenData } from '../../stores/data'
import { loginOf } from '../../stores/files'
import { closeNotices, notify, shortName } from '../../stores/notices'
import { hushConnected } from '../../stores/statusWatch'
import { closeEditTab, openTab, tabsOf, useUi } from '../../stores/ui'
import { ERROR_FIELDS, isBlocked, rememberBlock } from '../add-server/store'
import { CANCEL, choose } from '../editor/ask'
import { unsavedCount } from '../editor/store'
import { trustedBefore, trustedIn, type Trusted } from '../check/trusted'
import {
  authFailureOf,
  changesOf,
  draftOf,
  EDIT_FIELDS,
  firstChanged,
  modeOf,
  validateEdit,
  valuesOf,
  type AuthFailure,
  type EditField,
  type EditPatch,
  type EditValues
} from './diff'

export interface Edit {
  patch: EditPatch
  errors: Partial<Record<EditField, string>>
  /** 포커스를 둘 칸 */
  focus: EditField | null
  /** 사용자가 방금 연 것이라 포커스가 어디에 있든 가져온다 */
  grab: boolean
  /** 입력 대신 확인 화면이 보인다 */
  checking: boolean
  check: ConnectionCheck | null
  saving: boolean
  saveError: { code: string; message: string } | null
  /** [인증 재설정]으로 열었다 */
  failure: AuthFailure | null
  /** 이 탭에서 신뢰한 지문. 탭을 닫거나 [취소]하면 잊는다 */
  trusted?: Trusted
}

export const useEdit = create<{ byServer: Record<string, Edit> }>()(() => ({ byServer: {} }))

const empty = (): Edit => ({ patch: {}, errors: {}, focus: 'name', grab: true, checking: false, check: null, saving: false, saveError: null, failure: null })

const stops = new Map<string, Unsubscribe>()
/** 확인을 그만두면 올라가서, 늦게 온 답을 버린다 */
const runs = new Map<string, number>()
/** 확인을 시작할 때 보낸 값 */
const checked = new Map<string, ServerDraft>()

const serverOf = (id: string) => useData.getState().servers.find((s) => s.id === id)
const trustTag = (id: string): string => `trust:edit:${id}`

export function patchEdit(id: string, patch: Partial<Edit>): void {
  useEdit.setState(({ byServer }) => {
    const now = byServer[id]
    return now ? { byServer: { ...byServer, [id]: { ...now, ...patch } } } : {}
  })
}

export const editValues = (id: string): EditValues | null => {
  const server = serverOf(id)
  const edit = useEdit.getState().byServer[id]
  return server && edit ? valuesOf(server, edit.patch, useData.getState().keys[0]?.id) : null
}

/** 고치면 그 칸의 오류는 사라진다. 원래 값으로 돌려놓은 칸은 다시 서버를 따라간다 */
export function changeValue<F extends keyof EditPatch>(id: string, field: F, value: NonNullable<EditPatch[F]>): void {
  const server = serverOf(id)
  const edit = useEdit.getState().byServer[id]
  if (!server || !edit) return
  const original = valuesOf(server, {}, useData.getState().keys[0]?.id)
  const patch: EditPatch = { ...edit.patch, [field]: value }
  if (original[field] === value) delete patch[field]
  const at = field === 'keyId' ? 'key' : field === 'groupId' ? 'group' : field === 'authKind' ? 'method' : (field as EditField)
  patchEdit(id, { patch, errors: { ...edit.errors, [at]: undefined, ...(field === 'authKind' && { key: undefined, password: undefined }) } })
}

export function ensureEdit(id: string): void {
  if (serverOf(id) && !useEdit.getState().byServer[id]) useEdit.setState(({ byServer }) => ({ byServer: { ...byServer, [id]: empty() } }))
}

/** 편집 탭을 연다. 열려 있으면 그 탭으로. reset이면 인증 실패의 까닭을 보이고 인증 칸으로 */
export function openEdit(id: string, reset = false): void {
  const server = serverOf(id)
  if (!server) return
  ensureEdit(id)
  if (reset) {
    dropCheck(id)
    const failure = authFailureOf(server, useData.getState().statuses[id])
    patchEdit(id, { failure, focus: failure?.field ?? 'name', grab: true, checking: false, check: null, saveError: null })
  }
  openTab(id, 'edit')
}

/** 진행 중인 확인을 끝낸다 */
function dropCheck(id: string): void {
  runs.set(id, (runs.get(id) ?? 0) + 1)
  checked.delete(id)
  stops.get(id)?.()
  stops.delete(id)
  const check = useEdit.getState().byServer[id]?.check
  if (check) void api.check.cancel(check.id)
  closeNotices(trustTag(id))
}

function forget(id: string): void {
  dropCheck(id)
  useEdit.setState(({ byServer }) => {
    const { [id]: _gone, ...rest } = byServer
    return { byServer: rest }
  })
}

/** 입력으로 돌아간다. 적던 값은 그대로 */
export function backToInput(id: string, focus: EditField | null): void {
  dropCheck(id)
  const server = serverOf(id)
  const values = editValues(id)
  patchEdit(id, { checking: false, check: null, saveError: null, focus: focus ?? (server && values ? firstChanged(server, values) : 'name') })
}

const viewing = (id: string): boolean => {
  const { view, tabs } = useUi.getState()
  return view.kind === 'server' && view.serverId === id && tabsOf(tabs, id).activeId === 'edit'
}

/** 입력이 맞으면 true. 틀리면 첫 칸을 짚는다 */
function valid(id: string): boolean {
  const values = editValues(id)
  if (!values) return false
  const errors = validateEdit(values, useData.getState().servers.filter((s) => s.id !== id))
  const first = EDIT_FIELDS.find((f) => errors[f])
  if (first) patchEdit(id, { errors, focus: first })
  return !first
}

/** 그룹이 그사이 없어졌으면 서버가 지금 있는 그룹으로 */
const withGroup = (id: string, draft: ServerDraft): ServerDraft =>
  useData.getState().groups.some((g) => g.id === draft.groupId) ? draft : { ...draft, groupId: serverOf(id)?.groupId ?? draft.groupId }

export async function startEditCheck(id: string): Promise<void> {
  const edit = useEdit.getState().byServer[id]
  if (!edit || edit.saving || !features.connectionCheck) return
  if (!edit.checking && !valid(id)) return
  const server = serverOf(id)
  const values = editValues(id)
  if (!server || !values) return
  dropCheck(id)
  const run = runs.get(id)
  patchEdit(id, { errors: {}, checking: true, check: null, saveError: null, focus: null })
  const draft = draftOf(server, values)
  checked.set(id, draft)
  const started = await api.check.startEdit(id, withGroup(id, draft))
  if (run !== runs.get(id)) return void (started.ok && api.check.cancel(started.value))
  if (!started.ok) {
    const field = ERROR_FIELDS[started.code] ?? 'name'
    return patchEdit(id, { checking: false, errors: { [field]: started.message }, focus: field })
  }
  let asked = false
  stops.set(
    id,
    api.check.watch(started.value, (check) => {
      if (run !== runs.get(id)) return
      if (trustedBefore(useEdit.getState().byServer[id]?.trusted, check)) return void api.check.trustHostKey(check.id)
      patchEdit(id, { check })
      rememberBlock(check)
      if (check.result === 'needs-trust' && !asked && !viewing(id)) {
        asked = true
        notify({ tag: trustTag(id), tone: 'warning', title: '지문 확인이 필요해요', body: `${shortName(server.name)} 서버의 지문을 확인하면 이어서 진행해요` })
      }
      if (check.result === 'ok') void saveEdit(id, check.id)
      // 개발 메뉴로 상태를 통째로 바꾼 경우
      if (check.result === 'cancelled') backToInput(id, null)
    })
  )
}

export const forgetEditTrust = (id: string): void => patchEdit(id, { trusted: undefined })

export function trustEdit(id: string, checkId: string): void {
  closeNotices(trustTag(id))
  const check = useEdit.getState().byServer[id]?.check
  if (check?.id === checkId) patchEdit(id, { trusted: trustedIn(check) })
  void api.check.trustHostKey(checkId)
}

/** checkId가 없으면 "확인 없이 저장"(이름과 그룹만 바꾼 저장도) */
export async function saveEdit(id: string, checkId?: string): Promise<void> {
  const edit = useEdit.getState().byServer[id]
  const server = serverOf(id)
  const values = editValues(id)
  if (!edit || !server || !values || edit.saving) return
  const mode = modeOf(changesOf(server, values))
  if (!checkId) {
    if (mode === 'none' || (mode === 'connection' && isBlocked(values.host, values.port)) || !valid(id)) return
  }
  const draft = (checkId && checked.get(id)) || draftOf(server, values)
  // 로그인에 쓰는 것이 바뀌면 열어 둔 파일을 버린다
  const unsaved = loginOf({ ...server, ...draft, auth: draft.auth as Server['auth'] }) === loginOf(server) ? 0 : unsavedCount(id)
  if (unsaved > 0) {
    const answer = await choose({
      title: '서버를 저장할까요?',
      body: `저장 안 한 파일 ${unsaved}개의 고친 내용이 사라져요`,
      choices: [CANCEL, { id: 'save', label: '저장', variant: 'danger' }]
    })
    if (answer !== 'save' || useEdit.getState().byServer[id]?.saving) return
  }
  patchEdit(id, { saving: true, saveError: null })
  const result = await api.servers.update(id, withGroup(id, draft), checkId)
  if (!result.ok) {
    if (!useEdit.getState().byServer[id]) return
    const field = ERROR_FIELDS[result.code]
    // 고칠 칸이 없는 거절(오래된 확인 등)은 확인 화면에서 말한다
    if (!field && checkId) return patchEdit(id, { saving: false, saveError: { code: result.code, message: result.message } })
    dropCheck(id)
    const at = field ?? 'name'
    patchEdit(id, { saving: false, checking: false, check: null, errors: { [at]: result.message }, focus: at })
    return
  }
  hushConnected(id)
  // 바뀐 값이 목록에 온 뒤에 개요로 간다
  await whenData((d) => d.servers.some((s) => s.id === id && s.name === result.value.name && s.host === result.value.host))
  forget(id)
  closeEditTab(id)
  // 화면을 옮기면 성공 알림이 닫히니 옮긴 다음에 띄운다
  notify({ tag: `saved:${id}`, tone: 'success', title: `${shortName(result.value.name)} 서버를 저장했어요` })
}

// 탭을 닫거나 서버가 지워지면 적던 것과 확인을 버린다
useUi.subscribe(({ tabs }, before) => {
  if (tabs === before.tabs) return
  for (const id of Object.keys(useEdit.getState().byServer)) if (!tabs[id]?.tabs.some((t) => t.kind === 'edit')) forget(id)
})

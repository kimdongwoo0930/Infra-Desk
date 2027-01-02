// [다시 켜기] 화면을 연 서버와 마지막으로 받은 목록, 열어 둔 칸. 앱이 켜진 동안만
import { create } from 'zustand'
import type { ImageList, ReviveList, RunDraft, RunResult, RunSpec } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { checkRun } from '../../../../shared/rules/runSpec'
import { api } from '../../api'
import { useData } from '../../stores/data'
import { dialogName, noticeName } from '../../lib/midName'
import { notify } from '../../stores/notices'
import { openTab, useUi } from '../../stores/ui'
import { askContainers } from '../sudo/ask'

/** 연 칸. 환경변수의 값은 여기(메모리)에만 있고 칸을 떠나거나 화면이 잠기면 지운다 */
export interface RunForm {
  draft: RunDraft
  /** 지운 기록에서 왔는지 이미지에서 왔는지 */
  from: 'removed' | 'image'
  spec: RunSpec
  initial: string
  /** 한 번 보내 본 뒤에는 고치는 대로 다시 본다 */
  tried: boolean
  errors: Record<string, string>
  message?: string
  sending: boolean
  /** 칸마다의 번호. 확인을 다시 읽어도 같은 칸이다 */
  id: number
  /** [띄우기]를 눌러 틀린 칸이 나온 횟수. 누를 때마다 첫 칸으로 간다 */
  attempt: number
  /** [여러 줄 붙여넣기] 칸의 글. 값이라 여기에 두고 잠그면 지운다 */
  paste: string | null
  pasteWiped?: true
  /** 띄웠는데 바로 꺼진 것. 칸을 두고 지우고 다시 띄운다 */
  crashed?: string
}

interface State {
  open: Record<string, true | undefined>
  lists: Record<string, ReviveList | undefined>
  searching: Record<string, true | undefined>
  images: Record<string, ImageList | undefined>
  reading: Record<string, true | undefined>
  forms: Record<string, RunForm | undefined>
  /** 칸을 여는 중인 줄: "서버\n번호" */
  opening: Record<string, true | undefined>
}

export const useRevive = create<State>()(() => ({ open: {}, lists: {}, searching: {}, images: {}, reading: {}, forms: {}, opening: {} }))

const put = (serverId: string, list: ReviveList): void => useRevive.setState((s) => ({ lists: { ...s.lists, [serverId]: list } }))

/** 지금 아는 것만 다시 받는다. 서버를 찾지 않는다 */
export async function reloadRevive(serverId: string): Promise<void> {
  const list = await api.containers.reviveList(serverId)
  // 찾는 동안에는 찾은 끝이 아직 없다. 앞의 것을 지우지 않는다
  const before = useRevive.getState().lists[serverId]?.searched
  put(serverId, { ...list, ...(!list.searched && useRevive.getState().searching[serverId] && before && { searched: before }) })
}

export async function loadImages(serverId: string): Promise<void> {
  if (useRevive.getState().reading[serverId]) return
  useRevive.setState((s) => ({ reading: { ...s.reading, [serverId]: true } }))
  try {
    const got = await api.containers.reviveImages(serverId)
    useRevive.setState((s) => {
      // 못 읽었으면 앞의 것을 두고 그렇다고만
      const before = s.images[serverId]
      return { images: { ...s.images, [serverId]: got.state === 'failed' && before ? { ...before, state: 'failed' } : got } }
    })
  } finally {
    useRevive.setState((s) => ({ reading: { ...s.reading, [serverId]: undefined } }))
  }
}

export async function findRevive(serverId: string): Promise<void> {
  void loadImages(serverId)
  if (useRevive.getState().searching[serverId]) return
  useRevive.setState((s) => ({ searching: { ...s.searching, [serverId]: true } }))
  try {
    put(serverId, await api.containers.reviveFind(serverId))
  } finally {
    useRevive.setState((s) => ({ searching: { ...s.searching, [serverId]: undefined } }))
  }
}

/** 화면을 연다. 열 때마다 새로 찾는다 */
export function openRevive(serverId: string): void {
  // 적던 칸은 그대로: 칸은 [취소]·← 다시 켜기로 나갈 때만 버린다
  useRevive.setState((s) => ({ open: { ...s.open, [serverId]: true } }))
  void reloadRevive(serverId)
  void findRevive(serverId)
}

export function closeRevive(serverId: string): void {
  useRevive.setState((s) => (s.open[serverId] ? { open: { ...s.open, [serverId]: undefined } } : s))
}

const formOf = (serverId: string): RunForm | undefined => useRevive.getState().forms[serverId]
const setForm = (serverId: string, form: RunForm | undefined): void => useRevive.setState((s) => ({ forms: { ...s.forms, [serverId]: form } }))

const specOf = ({ name, ports, mounts, env, networks, restart, command }: RunDraft): RunSpec => ({ name, ports, mounts, env: env.map((key) => ({ name: key, value: '' })), networks, restart, command })

/** 칸을 고친다. 고치면 앞의 실패한 말은 지운다 */
export function editForm(serverId: string, change: Partial<RunSpec>): void {
  const form = formOf(serverId)
  if (!form) return
  const spec = { ...form.spec, ...change }
  // 다시 채운 줄은 지운 표시를 뗀다
  spec.env = spec.env.map((one) => (one.wiped && one.value !== '' ? { name: one.name, value: one.value } : one))
  setForm(serverId, { ...form, spec, message: undefined, errors: form.tried ? checkRun(spec) : {} })
}

export const edited = (form: RunForm): boolean => JSON.stringify(form.spec) !== form.initial

export const leaveForm = (serverId: string): void => setForm(serverId, undefined)

export function setPaste(serverId: string, paste: string | null): void {
  const form = formOf(serverId)
  if (!form) return
  const { pasteWiped: _, ...rest } = form
  setForm(serverId, { ...rest, paste })
}

/** 한 줄 칸에 여러 줄을 붙여 넣었다. 넣지 않고 말한다 */
export function refuseLines(serverId: string, row: number): void {
  const form = formOf(serverId)
  if (form) setForm(serverId, { ...form, errors: { ...form.errors, [`env.${row}`]: '여러 줄 값은 넣을 수 없어요' } })
}

/** 화면이 잠겼다: 환경변수의 값과 붙여넣기 칸의 글을 지우고, 지운 줄에 표시를 남긴다 */
export function wipeValues(serverId: string): void {
  const form = formOf(serverId)
  if (!form || !(form.paste || form.spec.env.some((one) => one.value !== ''))) return
  const env = form.spec.env.map((one) => (one.value === '' ? one : { name: one.name, value: '', wiped: true as const }))
  setForm(serverId, { ...form, spec: { ...form.spec, env }, ...(form.paste && { paste: '', pasteWiped: true as const }) })
}

/** 보내는 것. 화면의 표시는 뺀다 */
const sendable = (spec: RunSpec): RunSpec => ({ ...spec, env: spec.env.map(({ name, value }) => ({ name, value })) })

let listening = false
let lastForm = 0
function listenLock(): void {
  if (listening) return
  listening = true
  api.containers.onLocked(() => {
    for (const id of Object.keys(useRevive.getState().forms)) wipeValues(id)
  })
  // 서버를 목록에서 지웠으면 칸도 버린다
  useData.subscribe((data, before) => {
    if (data.servers === before.servers) return
    const now = new Set(data.servers.map((s) => s.id))
    for (const id of Object.keys(useRevive.getState().forms)) if (!now.has(id)) setForm(id, undefined)
  })
}

const password = (serverId: string, name: string): Promise<boolean> => askContainers(serverId, { title: `관리자 권한으로 ${dialogName(name)} 컨테이너를 띄울까요?`, button: '관리자 권한으로 띄우기' })

/** [다시 켜기]·[띄우기]: 서버에 확인하고 칸을 연다 */
export async function openForm(serverId: string, at: number, from: RunForm['from'], name: string): Promise<void> {
  const key = `${serverId}\n${at}`
  if (useRevive.getState().opening[key]) return
  listenLock()
  useRevive.setState((s) => ({ opening: { ...s.opening, [key]: true } }))
  try {
    let got = await api.containers.reviveForm(serverId, at)
    if (got.state === 'password') {
      if (!(await password(serverId, name))) return
      got = await api.containers.reviveForm(serverId, at)
    }
    // 그사이 화면을 닫았으면 열지 않는다
    if (!useRevive.getState().open[serverId]) return
    if (got.state !== 'ok') return void notify({ tag: `run:${key}`, tone: 'warning', title: `${noticeName(name)} 칸을 열지 못했어요`, body: got.state === 'password' ? '관리자 권한이 필요해요' : '서버에서 확인하지 못했어요. 다시 눌러 주세요' })
    const spec = specOf(got.draft)
    setForm(serverId, { draft: got.draft, from, spec, initial: JSON.stringify(spec), tried: false, errors: {}, sending: false, id: ++lastForm, attempt: 0, paste: null })
  } finally {
    useRevive.setState((s) => ({ opening: { ...s.opening, [key]: undefined } }))
  }
}

/** 받기가 끝났다. 그 이미지의 칸이 열려 있으면 확인을 다시 읽는다(채운 칸은 그대로). 칸을 보고 있으면 true */
export async function recheckForm(serverId: string, image: string): Promise<boolean> {
  const form = formOf(serverId)
  if (!form || form.draft.image !== image) return false
  const got = await api.containers.reviveForm(serverId, form.draft.at, true)
  const here = formOf(serverId)
  if (got.state === 'ok' && here && here.id === form.id) setForm(serverId, { ...here, draft: { ...here.draft, check: got.draft.check } })
  return here !== undefined && watching(serverId)
}

/** 그 서버의 [다시 켜기]를 보고 있다 */
function watching(serverId: string): boolean {
  const { view, tabs } = useUi.getState()
  return view.kind === 'server' && view.serverId === serverId && tabs[serverId]?.activeId === 'containers' && Boolean(useRevive.getState().open[serverId])
}

/** [띄우기]. 됐으면 새 컨테이너를 돌려주고, 아니면 칸에 까닭을 적는다 */
export async function submitForm(serverId: string, shown: (id: string, name: string) => void, replace = true): Promise<void> {
  // replace: 바로 꺼진 것을 아직 지우고 다시 띄울 수 있다
  const form = formOf(serverId)
  if (!form || form.sending) return
  const errors = checkRun(form.spec)
  if (Object.keys(errors).length > 0) return setForm(serverId, { ...form, tried: true, errors, attempt: form.attempt + 1 })
  setForm(serverId, { ...form, tried: true, errors: {}, message: undefined, sending: true })
  const { at } = form.draft
  const { name } = form.spec
  let got: RunResult
  try {
    got = await api.containers.reviveRun(serverId, at, sendable(form.spec), replace && form.crashed !== undefined)
    if (got.state === 'password' && (await password(serverId, name))) {
      // 처음 보낸 것을 다시 쓰지 않는다: 그사이 잠겨 지운 값이 남아 있게 된다. 지금의 칸을 다시 보고 보낸다
      const now = formOf(serverId)
      if (now?.id !== form.id) return
      const wrong = checkRun(now.spec)
      if (Object.keys(wrong).length > 0) return setForm(serverId, { ...now, sending: false, errors: wrong, attempt: now.attempt + 1 })
      got = await api.containers.reviveRun(serverId, at, sendable(now.spec), replace && now.crashed !== undefined)
    }
  } catch {
    got = { state: 'unknown' }
  }
  void reloadRevive(serverId)
  void loadImages(serverId)
  const here = formOf(serverId)
  const mine = here?.id === form.id ? here : undefined
  const tag = `run:${serverId}\n${name}`
  // 확인한 뒤에 이미지가 지워졌다: 말은 이미지 줄에, [이미지 받기]가 나오게. 적은 값은 그대로
  if (got.state === 'failed' && got.imageMissing && mine) {
    setForm(serverId, { ...mine, sending: false, message: undefined, errors: {}, draft: { ...mine.draft, check: { ...mine.draft.check, imageMissing: true } } })
    if (!watching(serverId)) notify({ tag, tone: 'warning', title: `${noticeName(name)} 컨테이너를 띄우지 못했어요`, body: '이미지가 서버에 없어요' })
    void recheckForm(serverId, mine.draft.image)
    return
  }
  if (got.state === 'exited') {
    const id = got.id
    // 칸을 두고 값도 둔다: 로그를 보고 돌아와 고쳐 다시 띄운다
    if (mine) setForm(serverId, { ...mine, sending: false, message: undefined, errors: {}, crashed: id })
    if (!mine || !watching(serverId)) notify({ tag, tone: 'warning', title: `${noticeName(name)} 컨테이너가 시작하자마자 꺼졌어요`, actions: [{ label: '로그 보기', onClick: () => (openTab(serverId, 'containers'), shown(id, name)) }] })
    return
  }
  if (got.state === 'done') {
    const id = got.id
    const visible = mine !== undefined && watching(serverId)
    if (mine) setForm(serverId, undefined)
    if (visible) return shown(id, name)
    return void notify({ tag, tone: 'success', title: `${noticeName(name)} 컨테이너를 띄웠어요`, actions: [{ label: '로그 보기', onClick: () => (openTab(serverId, 'containers'), shown(id, name)) }] })
  }
  const message =
    got.state === 'failed'
      ? revealed(got.message ?? '띄우지 못했어요')
      : got.state === 'busy'
        ? '띄우는 중이에요'
        : got.state === 'password'
          ? '관리자 권한이 필요해요'
          : got.state === 'unknown'
            ? '띄웠는지 아직 몰라요. 컨테이너 목록에서 확인해 주세요'
            : undefined
  const fields = got.state === 'invalid' || got.state === 'failed' ? got.errors : undefined
  // 어느 칸인지 알면 그 칸 아래에만
  if (mine) setForm(serverId, { ...mine, sending: false, ...(fields ? { errors: fields, message: undefined, attempt: mine.attempt + 1 } : message !== undefined && { message }) })
  if (!mine || !watching(serverId)) notify({ tag, tone: 'warning', title: `${noticeName(name)} 컨테이너를 띄우지 못했어요`, ...(message && { body: message, clamp: true }) })
}

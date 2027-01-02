// compose 재배포의 화면 쪽: 확인하는 중, 확인 창, 결과. 결과는 main이 갖고 있고 여기는 받아 보일 뿐이다
import { create } from 'zustand'
import type { ComposeCheck, ComposePlan, ComposeRefusal, ComposeRun } from '../../../../shared/models/containers'
import { NO_OPTIONS, type UpOptions } from '../../../../shared/rules/upOptions'
import type { Container } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { useData } from '../../stores/data'
import { closeNotices, notify } from '../../stores/notices'
import { openTab, useUi } from '../../stores/ui'
import { docKey, useDocs } from '../editor/store'
import { askContainers } from '../sudo/ask'
import { closeRevive } from './reviveOpen'
import { dialogName, noticeName } from '../../lib/midName'
import { composeReads, composeSummary, redeployRisk, tilde, composeUnseen, objectMark } from './rules'

/** 하려는 일의 말. 컨테이너가 없는 것은 띄우기 */
export const verbOf = (fresh: boolean | undefined) =>
  fresh
    ? { name: '띄우기', doing: '띄우는 중', done: '띄웠어요', failed: '띄우지 못했어요', cannot: '띄울 수 없어요', busy: '이 서버에서 아직 띄우고 있어요', ask: '띄울까요?', admin: '관리자 권한으로 띄우기' }
    : { name: '재배포', doing: '재배포하는 중', done: '재배포했어요', failed: '재배포하지 못했어요', cannot: '재배포할 수 없어요', busy: '재배포하는 중이에요', ask: '재배포할까요?', admin: '관리자 권한으로 재배포' }

/** 비밀번호 창에 적을, 하려던 일 */
const askWords = (name: string, fresh?: boolean) => ({ title: `관리자 권한으로 ${dialogName(name)} compose를 ${verbOf(fresh).ask}`, button: verbOf(fresh).admin })

export interface ComposeAsking {
  serverId: string
  plan: ComposePlan
  /** 확인 창의 체크 둘 */
  options: UpOptions
  /** 끊기는 포트와 접속하는 길을 가리는 데 */
  containers: readonly Container[]
  /** 편집기에 저장하지 않은 채 열린, 재배포가 읽는 파일의 이름 */
  unsaved?: string[]
  /** 눌렀던 버튼. 창을 그냥 닫으면 포커스가 돌아간다 */
  back?: HTMLElement
}

interface State {
  /** 서버마다 상세 자리에 결과를 보이고 있는 project */
  open: Record<string, string | undefined>
  runs: Record<string, ComposeRun | undefined>
  /** 누른 뒤 확인하거나 시작하는 중 */
  working: Record<string, true | undefined>
  asking: ComposeAsking | null
  /** 방금 연 결과의 제목으로 포커스를 옮긴다 */
  focus: boolean
}

export const useCompose = create<State>()(() => ({ open: {}, runs: {}, working: {}, asking: null, focus: false }))

export const runKey = (serverId: string, project: string): string => `${serverId}\n${project}`

/** 알림에 적는 스택 이름 */
export const stackName = noticeName

export const REFUSED: Record<ComposeRefusal, string> = {
  busy: '이 서버에서 아직 재배포하고 있어요',
  v1: 'compose v1로 만든 스택이라 여기서 재배포할 수 없어요',
  gone: '이 스택의 컨테이너를 찾지 못했어요',
  differs: '서비스끼리 compose 파일이나 폴더가 달라요',
  path: 'compose 파일 경로를 쓸 수 없어요',
  'image-labels': '이미지에 compose 경로가 적혀 있어서 막았어요. 터미널에서 직접 실행해 주세요',
  unsafe: '다른 계정이 고칠 수 있는 파일이라 막았어요. 권한을 확인해 주세요',
  notfile: 'compose 파일을 찾지 못했어요',
  nocompose: '이 서버에는 compose v2가 없어요',
  untrusted: '이 서버의 docker는 관리자 권한으로 부를 수 없어요',
  many: '컨테이너가 너무 많아요',
  owner: '다른 계정의 파일이라 막았어요. 내 계정이나 root의 파일만 띄워요',
  taken: '같은 이름의 스택이 이미 있어요. compose 파일에 name을 적어 주세요',
  noname: '파일에 name을 적어 주세요',
  badfile: 'compose 파일이 아니거나 틀린 곳이 있어요'
}

/** 그 서버의 컨테이너 탭을 보고 있다 */
function watching(serverId: string): boolean {
  const { view, tabs } = useUi.getState()
  return view.kind === 'server' && view.serverId === serverId && tabs[serverId]?.activeId === 'containers'
}

const tagOf = (serverId: string, project: string): string => `compose:${serverId}:${project}`

export function openResult(serverId: string, project: string): void {
  useCompose.setState((s) => ({ open: { ...s.open, [serverId]: project }, focus: true }))
  void load(serverId, project)
}

export function hideResult(serverId: string): void {
  useCompose.setState((s) => (s.open[serverId] === undefined ? s : { open: { ...s.open, [serverId]: undefined }, focus: false }))
}

/** [닫기]. 끝난 것은 지우고, 도는 것은 가리기만 한다 */
export function closeResult(serverId: string, run: ComposeRun): void {
  hideResult(serverId)
  if (run.status === 'running') return
  useCompose.setState((s) => ({ runs: { ...s.runs, [runKey(serverId, run.project)]: undefined } }))
  void api.containers.composeDismiss(serverId, run.project)
}

const showResult = (serverId: string, project: string) => ({
  label: '결과 보기',
  onClick: () => {
    closeNotices(tagOf(serverId, project))
    openTab(serverId, 'containers')
    openResult(serverId, project)
  }
})

function receive(serverId: string, run: ComposeRun): void {
  const key = runKey(serverId, run.project)
  const before = useCompose.getState().runs[key]
  useCompose.setState((s) => ({ runs: { ...s.runs, [key]: run } }))
  // 결과를 보고 있을 때만 알리지 않는다. 닫고 탭에 남아 있으면 끝난 것을 알 수 없다
  if (run.status === 'running' || (watching(serverId) && useCompose.getState().open[serverId] === run.project)) return
  const tag = tagOf(serverId, run.project)
  const verb = verbOf(run.fresh)
  const server = useData.getState().servers.find((one) => one.id === serverId)
  if (run.exited?.length && !before?.exited?.length) {
    notify({ tag, tone: 'warning', title: `${revealed(run.exited.join(', '))} 서비스가 시작하자마자 꺼졌어요`, actions: [showResult(serverId, run.project)] })
  } else if (before && before.status !== 'running') return
  else if (run.status === 'done') {
    notify({ tag, tone: 'success', title: `${stackName(run.project)} 스택을 ${verb.done}`, body: [composeSummary(run.services), server?.name].filter(Boolean).join(' · ') })
  } else if (run.status === 'failed') {
    notify({ tag, tone: 'warning', title: `${stackName(run.project)} 스택을 ${verb.failed}`, actions: [showResult(serverId, run.project)] })
  } else {
    notify({ tag, tone: 'warning', title: `${stackName(run.project)} 스택 ${verb.name}`, body: composeUnseen(run).title, actions: [showResult(serverId, run.project)] })
  }
}

let listening = false

export function listenCompose(): void {
  if (listening) return
  listening = true
  api.containers.onCompose(receive)
}

/** 창을 새로 고친 뒤처럼 main만 아는 결과를 가져온다 */
export async function load(serverId: string, project: string): Promise<void> {
  listenCompose()
  const run = await api.containers.composeRun(serverId, project)
  if (run) useCompose.setState((s) => ({ runs: { ...s.runs, [runKey(serverId, project)]: run } }))
}

/** 체크는 스택마다 이 앱이 켜진 동안만 기억한다 */
const chosen = new Map<string, UpOptions>()

/** 이 계획에서 고를 수 있는 것만 */
const optionsFor = (serverId: string, plan: ComposePlan): UpOptions => {
  const last = chosen.get(runKey(serverId, plan.project)) ?? NO_OPTIONS
  return { pull: last.pull && Boolean(plan.canPull), build: last.build && Boolean(plan.builds?.length) }
}

export function choose(asking: ComposeAsking, change: Partial<UpOptions>): void {
  const options = { ...asking.options, ...change }
  chosen.set(runKey(asking.serverId, asking.plan.project), options)
  useCompose.setState({ asking: { ...asking, options } })
}

const working = (key: string, on: boolean): void => useCompose.setState((s) => ({ working: { ...s.working, [key]: on || undefined } }))

/** 끊긴 재배포의 [결과 보기] */
export async function resumeRedeploy(serverId: string, project: string): Promise<void> {
  let got = await api.containers.composeResume(serverId, project)
  if (got.state === 'password') {
    if (!(await askContainers(serverId, { title: `관리자 권한으로 ${dialogName(project)}의 결과를 볼까요?`, button: '결과 보기' }))) return
    got = await api.containers.composeResume(serverId, project)
  }
  if (got.state !== 'started') notify({ tag: tagOf(serverId, project), tone: 'warning', title: '아직 이어 보지 못했어요', body: '서버에 다시 붙은 뒤에 눌러 주세요' })
}

/** [compose 재배포]: 라벨을 다시 읽고 확인한 뒤 묻는다 */
export async function redeploy(serverId: string, project: string, containers: readonly Container[], always = false): Promise<void> {
  await check(serverId, { key: runKey(serverId, project), tag: tagOf(serverId, project), name: project, containers, always, ask: () => api.containers.composeCheck(serverId, project) })
}

/** [다시 켜기]의 줄(번호)이나 파일 트리에서 고른 파일(경로). name은 아직 스택 이름을 모를 때 부를 말 */
export type Bringing = { at: number; name: string; project?: string } | { path: string; name: string }

export const bringKey = (serverId: string, what: Bringing): string => `${serverId}\n${'at' in what ? `#${what.at}` : what.path}`

/** [띄우기]: 컨테이너가 남아 있는 스택이면 재배포의 확인 창이 된다 */
export async function bringUp(serverId: string, what: Bringing, containers: readonly Container[]): Promise<void> {
  await check(serverId, {
    key: bringKey(serverId, what),
    tag: `compose-up:${bringKey(serverId, what)}`,
    name: what.name,
    fresh: true,
    containers,
    ask: () => ('at' in what ? api.containers.composeCheckFile(serverId, what.at) : api.containers.composeCheckPath(serverId, what.path))
  })
}

interface Checking {
  key: string
  tag: string
  /** 알림에 적는 이름 */
  name: string
  fresh?: boolean
  containers: readonly Container[]
  /** 설정을 껐어도 묻는다 */
  always?: boolean
  ask: () => Promise<ComposeCheck>
}

async function check(serverId: string, { key, tag, name, fresh, containers, always, ask }: Checking): Promise<void> {
  if (useCompose.getState().working[key]) return
  listenCompose()
  // 누른 버튼은 확인하는 동안 꺼져 창이 포커스를 돌려줄 곳을 모른다
  const back = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined
  working(key, true)
  const verb = verbOf(fresh)
  const cannot = (body: string, terminal = false): void =>
    notify({ tag, tone: 'warning', title: `${stackName(name)}${fresh ? objectMark(name) : ' 스택을'} ${verb.cannot}`, body, ...(terminal && { actions: [{ label: '터미널 열기', onClick: () => openTab(serverId, 'terminal') }] }) })
  try {
    let got = await ask()
    if (got.state === 'password') {
      if (!(await askContainers(serverId, askWords(name, fresh)))) return
      got = await ask()
    }
    if (got.state === 'refused') {
      const user = useData.getState().servers.find((one) => one.id === serverId)?.user ?? ''
      const where = got.file === undefined ? '' : `: ${revealed(tilde(got.file, user))}`
      const why = got.folder && got.why === 'unsafe' ? '다른 계정이 고칠 수 있는 폴더라 막았어요. 권한을 확인해 주세요' : got.folder && got.why === 'owner' ? '다른 계정의 폴더라 막았어요. 내 계정이나 root의 것만 띄워요' : got.why === 'busy' ? verb.busy : REFUSED[got.why]
      return void cannot(why + where, ['nocompose', 'v1', 'image-labels', 'path'].includes(got.why))
    }
    if (got.state !== 'ok') return void cannot(got.state === 'busy' ? (fresh ? '띄우는 중이에요' : verb.busy) : got.state === 'password' ? '관리자 권한이 필요해요' : '서버에서 확인하지 못했어요')
    const { plan } = got
    const options = optionsFor(serverId, plan)
    // 체크를 켜지 않았을 때의 것
    const { access } = redeployRisk(plan, containers)
    const { docs } = useDocs.getState()
    const unsaved = [...composeReads(plan.command, plan.project, containers)].filter((path) => docs[docKey(serverId, path)]?.dirty).map((path) => path.slice(path.lastIndexOf('/') + 1))
    // 컨테이너가 없는 것을 띄우는 것은 늘 묻는다. 재배포는 접속하는 길이 끊길 수 있거나, 빈 값이 되거나, 미리 볼 수 없거나, 저장하지 않은 파일이 있으면 설정을 꺼도 묻는다
    if (always || plan.fresh || (useData.getState().settings?.confirm.composeRedeploy ?? true) || access || plan.unset || plan.blind || plan.writableBy || unsaved.length || options.pull || options.build) useCompose.setState({ asking: { serverId, plan, options, containers, ...(unsaved.length && { unsaved }), ...(back && { back }) } })
    else await run(serverId, plan.project, plan.ticket)
  } finally {
    working(key, false)
  }
}

async function run(serverId: string, project: string, ticket: string, fresh?: boolean, options: UpOptions = NO_OPTIONS): Promise<void> {
  const tag = tagOf(serverId, project)
  let got = await api.containers.composeStart(serverId, project, ticket, options)
  if (got.state === 'password') {
    if (!(await askContainers(serverId, askWords(project, fresh)))) return
    got = await api.containers.composeStart(serverId, project, ticket, options)
  }
  if (got.state === 'started') {
    // 결과를 닫으면 컨테이너 목록이 보이게
    closeRevive(serverId)
    return openResult(serverId, project)
  }
  notify({ tag, tone: 'warning', title: `${stackName(project)} 스택을 ${verbOf(fresh).failed}`, body: got.state === 'busy' ? '이 스택에 하는 중인 일이 있어요' : '다시 눌러 확인해 주세요' })
}

/** 확인 창의 [취소]와 Esc */
export function cancelRedeploy({ back }: ComposeAsking): void {
  useCompose.setState({ asking: null })
  // 창이 포커스를 돌려준 뒤에
  if (back) setTimeout(() => back.isConnected && back.focus(), 50)
}

/** 확인 창의 [재배포]·[띄우기] */
export async function confirmRedeploy({ serverId, plan, options }: ComposeAsking): Promise<void> {
  const key = runKey(serverId, plan.project)
  useCompose.setState({ asking: null })
  working(key, true)
  try {
    await run(serverId, plan.project, plan.ticket, plan.fresh, options)
  } finally {
    working(key, false)
  }
}

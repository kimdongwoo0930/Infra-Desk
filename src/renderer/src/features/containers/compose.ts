// compose 재배포의 화면 쪽: 확인하는 중, 확인 창, 결과. 결과는 main이 갖고 있고 여기는 받아 보일 뿐이다
import { create } from 'zustand'
import type { ComposePlan, ComposeRefusal, ComposeRun } from '../../../../shared/models/containers'
import type { Container } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { useData } from '../../stores/data'
import { closeNotices, notify } from '../../stores/notices'
import { openTab, useUi } from '../../stores/ui'
import { docKey, useDocs } from '../editor/store'
import { askContainers } from '../sudo/ask'
import { dialogName, noticeName } from '../../lib/midName'
import { composeReads, composeSummary, redeployRisk, tilde, composeUnseen } from './rules'

/** 비밀번호 창에 적을, 하려던 일 */
const redeployAsk = (project: string) => ({ title: `관리자 권한으로 ${dialogName(project)} compose를 재배포할까요?`, button: '관리자 권한으로 재배포' })

export interface ComposeAsking {
  serverId: string
  plan: ComposePlan
  /** 다시 만드는 동안 끊기는 밖의 포트 */
  ports: string[]
  /** 이 스택으로 서버에 접속하고 있을 수 있다 */
  access: boolean
  /** 편집기에 저장하지 않은 채 열린, 재배포가 읽는 파일의 이름 */
  unsaved?: string[]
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
  noname: 'compose 파일의 이름을 알 수 없어요. 파일을 확인해 주세요'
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
  const server = useData.getState().servers.find((one) => one.id === serverId)
  if (run.exited?.length && !before?.exited?.length) {
    notify({ tag, tone: 'warning', title: `${revealed(run.exited.join(', '))} 서비스가 시작하자마자 꺼졌어요`, actions: [showResult(serverId, run.project)] })
  } else if (before && before.status !== 'running') return
  else if (run.status === 'done') {
    notify({ tag, tone: 'success', title: `${stackName(run.project)} 스택을 재배포했어요`, body: [composeSummary(run.services), server?.name].filter(Boolean).join(' · ') })
  } else if (run.status === 'failed') {
    notify({ tag, tone: 'warning', title: `${stackName(run.project)} 스택을 재배포하지 못했어요`, actions: [showResult(serverId, run.project)] })
  } else {
    notify({ tag, tone: 'warning', title: `${stackName(run.project)} 스택 재배포`, body: composeUnseen(run).title, actions: [showResult(serverId, run.project)] })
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

const working = (key: string, on: boolean): void => useCompose.setState((s) => ({ working: { ...s.working, [key]: on || undefined } }))

/** [compose 재배포]: 라벨을 다시 읽고 확인한 뒤 묻는다 */
export async function redeploy(serverId: string, project: string, containers: readonly Container[]): Promise<void> {
  const key = runKey(serverId, project)
  if (useCompose.getState().working[key]) return
  listenCompose()
  working(key, true)
  const tag = tagOf(serverId, project)
  const cannot = (body: string, terminal = false): void =>
    notify({ tag, tone: 'warning', title: `${stackName(project)} 스택을 재배포할 수 없어요`, body, ...(terminal && { actions: [{ label: '터미널 열기', onClick: () => openTab(serverId, 'terminal') }] }) })
  try {
    let got = await api.containers.composeCheck(serverId, project)
    if (got.state === 'password') {
      if (!(await askContainers(serverId, redeployAsk(project)))) return
      got = await api.containers.composeCheck(serverId, project)
    }
    if (got.state === 'refused') {
      const user = useData.getState().servers.find((one) => one.id === serverId)?.user ?? ''
      const where = got.file === undefined ? '' : `: ${revealed(tilde(got.file, user))}`
      const why = got.folder && got.why === 'unsafe' ? '다른 계정이 고칠 수 있는 폴더라 막았어요. 권한을 확인해 주세요' : REFUSED[got.why]
      return void cannot(why + where, ['nocompose', 'v1', 'image-labels', 'path'].includes(got.why))
    }
    if (got.state !== 'ok') return void cannot(got.state === 'busy' ? '재배포하는 중이에요' : got.state === 'password' ? '관리자 권한이 필요해요' : '서버에서 확인하지 못했어요')
    const { ports, access } = redeployRisk(got.plan, containers)
    const { docs } = useDocs.getState()
    const unsaved = [...composeReads(got.plan.command, project, containers)].filter((path) => docs[docKey(serverId, path)]?.dirty).map((path) => path.slice(path.lastIndexOf('/') + 1))
    // 접속하는 길이 끊길 수 있거나, 빈 값이 되거나, 미리 볼 수 없거나, 저장하지 않은 파일이 있으면 설정을 꺼도 묻는다
    if ((useData.getState().settings?.confirm.composeRedeploy ?? true) || access || got.plan.unset || got.plan.blind || unsaved.length) useCompose.setState({ asking: { serverId, plan: got.plan, ports, access, ...(unsaved.length && { unsaved }) } })
    else await run(serverId, project, got.plan.ticket)
  } finally {
    working(key, false)
  }
}

async function run(serverId: string, project: string, ticket: string): Promise<void> {
  const tag = tagOf(serverId, project)
  let got = await api.containers.composeStart(serverId, project, ticket)
  if (got.state === 'password') {
    if (!(await askContainers(serverId, redeployAsk(project)))) return
    got = await api.containers.composeStart(serverId, project, ticket)
  }
  if (got.state === 'started') return openResult(serverId, project)
  notify({ tag, tone: 'warning', title: `${stackName(project)} 스택을 재배포하지 못했어요`, body: got.state === 'busy' ? '이 스택에 하는 중인 일이 있어요' : '다시 눌러 확인해 주세요' })
}

/** 확인 창의 [재배포] */
export async function confirmRedeploy({ serverId, plan }: ComposeAsking): Promise<void> {
  const key = runKey(serverId, plan.project)
  useCompose.setState({ asking: null })
  working(key, true)
  try {
    await run(serverId, plan.project, plan.ticket)
  } finally {
    working(key, false)
  }
}

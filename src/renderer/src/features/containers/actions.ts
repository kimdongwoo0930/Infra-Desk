// 시작·정지·재시작과 셸 열기. 버튼과 우클릭 메뉴가 같이 쓴다. 상태는 main이 다시 읽은 목록이 답이라 여기서 미리 바꾸지 않는다
import { create } from 'zustand'
import type { Container, ContainerBusy, ContainerChange } from '../../../../shared/models/containers'
import { carriesAccess } from '../../../../shared/rules/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { useData } from '../../stores/data'
import { notify, shortName } from '../../stores/notices'
import { useUi } from '../../stores/ui'
import { askContainers } from '../sudo/ask'
import { openContainer, useContainersUi } from './store'

export const BUSY_TEXT = (busy: ContainerBusy): string => (busy === 'redeploy' ? '재배포하는 중' : CHANGE_TEXT[busy].doing)

export const CHANGE_TEXT: Record<ContainerChange, { label: string; doing: string }> = {
  start: { label: '시작', doing: '시작하는 중' },
  stop: { label: '정지', doing: '정지 중' },
  restart: { label: '재시작', doing: '재시작하는 중' }
}

export interface Asking {
  serverId: string
  container: Container
  /** 확인 창이 누가 필요로 하는지 말할 때 본다 */
  all: readonly Container[]
  change: Exclude<ContainerChange, 'start'>
}

export const useAsking = create<{ asking: Asking | null }>()(() => ({ asking: null }))

/** 그 서버의 컨테이너 탭을 보고 있다 */
function watching(serverId: string): boolean {
  const { view, tabs } = useUi.getState()
  return view.kind === 'server' && view.serverId === serverId && tabs[serverId]?.activeId === 'containers'
}

export async function perform(serverId: string, container: Pick<Container, 'id' | 'name'>, change: ContainerChange): Promise<void> {
  const name = shortName(revealed(container.name))
  const { label } = CHANGE_TEXT[change]
  const tag = `container-change:${serverId}:${container.id}`
  let result = await api.containers.change(serverId, container.id, change)
  if (result.state === 'password') {
    // 창을 닫으면 아무것도 하지 않는다
    if (!(await askContainers(serverId))) return
    result = await api.containers.change(serverId, container.id, change)
  }
  if (result.state === 'failed' || result.state === 'password') {
    notify({ tag, tone: 'warning', title: `${name} 컨테이너를 ${label}하지 못했어요`, ...(result.state === 'failed' && result.message && { body: revealed(result.message) }) })
  } else if (result.state === 'unknown') {
    notify({ tag, tone: 'warning', title: `${name} 컨테이너의 ${label}가 끝났는지 아직 몰라요` })
  } else if (result.state === 'exited') {
    const showLog = (): void => {
      useContainersUi.setState({ tab: 'logs' })
      openContainer(serverId, { id: container.id, name: container.name })
    }
    notify({ tag, tone: 'warning', title: `${name} 컨테이너가 시작하자마자 꺼졌어요`, actions: [{ label: '로그 보기', onClick: showLog }] })
  } else if (result.state === 'done' && !watching(serverId)) {
    const server = useData.getState().servers.find((one) => one.id === serverId)
    notify({ tag, tone: 'success', title: `${name} 컨테이너를 ${label}했어요`, ...(server && { body: server.name }) })
  }
}

/** 정지·재시작은 묻는다(설정에서 끌 수 있다). 접속하는 길일 수 있는 것의 정지는 꺼도 묻는다 */
export function request(serverId: string, container: Container, all: readonly Container[], change: ContainerChange): void {
  const ask = change !== 'start' && ((useData.getState().settings?.confirm.stopContainer ?? true) || (change === 'stop' && carriesAccess(container)))
  if (ask) useAsking.setState({ asking: { serverId, container, all, change: change as Asking['change'] } })
  else void perform(serverId, container, change)
}

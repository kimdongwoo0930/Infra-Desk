// [이미지 받기]의 화면 쪽. 받는 것은 main이 갖고 있고 여기는 받아 보일 뿐이다
import { create } from 'zustand'
import type { PullRun } from '../../../../shared/models/containers'
import { IMAGE_REF } from '../../../../shared/rules/imageRef'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { dialogName, noticeName } from '../../lib/midName'
import { notify } from '../../stores/notices'
import { askContainers } from '../sudo/ask'
import { loadImages, recheckForm } from './reviveOpen'

interface State {
  /** "서버\n이름" */
  runs: Record<string, PullRun | undefined>
  /** 누른 뒤 시작하는 중 */
  starting: Record<string, true | undefined>
}

export const usePulls = create<State>()(() => ({ runs: {}, starting: {} }))

export const pullKey = (serverId: string, image: string): string => `${serverId}\n${image}`

const put = (serverId: string, run: PullRun): void => usePulls.setState((s) => ({ runs: { ...s.runs, [pullKey(serverId, run.image)]: run } }))

const words = (image: string) => ({ title: `관리자 권한으로 ${dialogName(image)} 이미지를 받을까요?`, button: '관리자 권한으로 받기' })

function failed(serverId: string, image: string, message: string | undefined): void {
  notify({ tag: `pull:${pullKey(serverId, image)}`, tone: 'warning', title: `${noticeName(image)} 이미지를 받지 못했어요`, ...(message && { body: revealed(message), clamp: true }) })
}

function receive(serverId: string, run: PullRun): void {
  const before = usePulls.getState().runs[pullKey(serverId, run.image)]
  put(serverId, run)
  if (run.status === 'running' || (before && before.status !== 'running')) return
  // 목록과 열린 칸의 확인을 다시 읽는다. 칸을 보고 있으면 거기에 보여서 알리지 않는다
  void loadImages(serverId)
  void recheckForm(serverId, run.image).then((seen) => {
    if (seen) return
    const name = noticeName(run.image)
    const title = run.same === true ? `${name} 이미지는 이미 최신이에요` : run.same === false ? `${name}의 새 이미지를 받았어요` : `${name} 이미지를 받았어요`
    if (run.status === 'done') notify({ tag: `pull:${pullKey(serverId, run.image)}`, tone: 'success', title })
    else failed(serverId, run.image, run.message)
  })
}

let listening = false

export function listenPulls(): void {
  if (listening) return
  listening = true
  api.containers.onPull(receive)
}

/** 돌아오면 이어서 보이게 */
export async function loadPulls(serverId: string): Promise<void> {
  listenPulls()
  for (const run of await api.containers.pullList(serverId)) put(serverId, run)
}

export async function startPull(serverId: string, at: number, image: string): Promise<void> {
  const key = pullKey(serverId, image)
  const { starting, runs } = usePulls.getState()
  if (starting[key] || runs[key]?.status === 'running') return
  listenPulls()
  // 번호뿐인 것은 받을 곳이 없다
  if (!IMAGE_REF.test(image) || image.startsWith('sha256:')) return put(serverId, { image, status: 'failed', message: '이름이 없는 이미지라 받을 곳이 없어요' })
  usePulls.setState((s) => ({ starting: { ...s.starting, [key]: true } }))
  try {
    let got = await api.containers.pullStart(serverId, at)
    if (got.state === 'password') {
      if (!(await askContainers(serverId, words(image)))) return
      got = await api.containers.pullStart(serverId, at)
    }
    if (got.state === 'started') return await loadPulls(serverId)
    failed(serverId, image, got.state === 'busy' ? '이미 받는 중이에요' : got.state === 'password' ? '관리자 권한이 필요해요' : '서버에서 시작하지 못했어요')
  } finally {
    usePulls.setState((s) => ({ starting: { ...s.starting, [key]: undefined } }))
  }
}

/** 끊긴 받기의 [결과 보기] */
export async function resumePull(serverId: string, image: string): Promise<void> {
  let got = await api.containers.pullResume(serverId, image)
  if (got.state === 'password') {
    if (!(await askContainers(serverId, { title: `관리자 권한으로 ${dialogName(image)} 받기의 결과를 볼까요?`, button: '결과 보기' }))) return
    got = await api.containers.pullResume(serverId, image)
  }
  if (got.state !== 'started') notify({ tag: `pull:${pullKey(serverId, image)}`, tone: 'warning', title: '아직 이어 보지 못했어요', body: '서버에 다시 붙은 뒤에 눌러 주세요' })
}

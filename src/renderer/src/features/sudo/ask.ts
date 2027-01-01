// 관리자 권한의 창을 띄우는 곳. 한 번에 하나만 띄운다. 비밀번호는 여기를 지나지 않는다(창의 칸에서 바로 main으로)
import { create } from 'zustand'
import { adminSaveAsksEachTime } from '../../../../shared/config/limits'
import type { Result } from '../../../../shared/models/result'
import { api } from '../../api'
import { notify } from '../../stores/notices'

export interface SaveTarget {
  path: string
  uid?: number
  mode: number
}

/** 열기와 저장이 아닌 파일 일 */
export type WorkVerb = 'create' | 'rename' | 'paste' | 'delete'
/** 창이 말하는 일. 전송도 같은 창이다 */
export type AdminVerb = WorkVerb | 'upload' | 'download' | 'ports' | 'containers'

export interface TransferTarget {
  /** 창의 표에 적는 것. 업로드는 올릴 곳 하나, 다운로드는 받을 것들 */
  items: string[]
  /** 다운로드의 일부만 못 읽을 때 그 수. 있으면 [빼고 다운로드]가 같이 있다 */
  denied?: number
  /** 다운로드만. 앱이 창을 거치라고 했으면(되살린 줄) 비밀번호가 필요 없어도 띄운다 */
  must?: boolean
  /** 업로드만. 실패한 줄에서 띄운 것. 고른 폴더는 쓸 수 있고 안의 폴더만 막힌 것일 수 있다 */
  retry?: boolean
}

/** failed: 창을 띄우지 못했다(알렸다). closed: 사용자가 닫았다 */
export type TransferChoice = 'admin' | 'without' | 'closed' | 'failed'

export interface ContainerAsk {
  title: string
  button: string
  /** 안 주면 "일반 권한으로는 Docker를 쓸 수 없어요" */
  body?: string
  /** 비밀번호 칸 아래의 말. 안 주면 얼마 동안 기억하는지 */
  hint?: string
}

export type SudoAsk = {
  serverId: string
  /** 무엇을 여는지. 여럿이 함께 부르면 처음 것 */
  path: string
  needsPassword: boolean
  /** 저장이면 있다. 둘 다 없으면 열기 */
  save?: SaveTarget
  work?: AdminVerb
  /** work가 'upload'나 'download'면 있다 */
  transfer?: TransferTarget
  /** 컨테이너에서 하려던 일의 말. 없으면 보기 */
  words?: ContainerAsk
  /** [빼고 다운로드] */
  without?: () => void
  /** 비밀번호를 파일이 아닌 곳에 건넨다(열린 포트의 이름, 컨테이너) */
  unlock?: (password: string) => Promise<Result<unknown>>
  done: (ok: boolean) => void
}

export const useSudo = create<{ asking: SudoAsk | null }>()(() => ({ asking: null }))

const unlocked = new Set<(serverId: string) => void>()
/** 비밀번호가 맞아서 관리자 권한을 쓸 수 있게 됐을 때. 거절됐던 것을 다시 읽는다 */
export const onUnlocked = (listener: (serverId: string) => void): void => void unlocked.add(listener)

let line: Promise<unknown> = Promise.resolve()

type Answered = boolean | 'without' | 'failed'

function queued(serverId: string, path: string, save?: SaveTarget, work?: AdminVerb, transfer?: TransferTarget): Promise<Answered> {
  const mine = line.then(async () => {
    // 만들기·이름·붙여넣기의 확인은 폴더마다, 저장은 파일마다. 삭제는 따로 창이 있어 비밀번호만 받는다
    // 다운로드는 확인한 폴더를 보지 않는다. 화면은 받을 것의 서버 경로를 모를 수 있어 넘기지 않는다
    const at = work === 'download' ? undefined : work && work !== 'delete' ? path : save?.path
    const asks = await api.files.sudoAsks(serverId, at, Boolean(work))
    if (!asks.ok) {
      notify({ tag: `sudo:${serverId}`, tone: 'warning', title: asks.message })
      return 'failed'
    }
    const { password, confirmed } = asks.value
    // 열기는 비밀번호가 필요 없으면(앞의 창에서 받았다) 그대로 간다
    const open = !save && !work
    // 다운로드는 읽기라 확인을 묻지 않는다
    const asked = work === 'delete' || (work === 'download' && !transfer?.must) || (save !== undefined && !adminSaveAsksEachTime && confirmed) || (work !== undefined && work !== 'download' && confirmed)
    if (!password && (open || asked)) {
      if (open) for (const listener of unlocked) listener(serverId)
      return true
    }
    return new Promise<Answered>((resolve) => {
      useSudo.setState({
        asking: {
          serverId,
          path,
          needsPassword: password,
          save,
          work,
          transfer,
          ...(transfer?.denied && {
            without: () => {
              useSudo.setState({ asking: null })
              void api.files.unlockCancel(serverId).catch(() => {})
              resolve('without')
            }
          }),
          done: (ok) => {
            useSudo.setState({ asking: null })
            // 확인하는 중에 닫았으면 맞았어도 기억하지 않는다
            if (!ok) void api.files.unlockCancel(serverId).catch(() => {})
            if (ok) for (const listener of unlocked) listener(serverId)
            resolve(ok)
          }
        }
      })
    })
  })
  line = mine.catch(() => {})
  return mine.catch((): 'failed' => 'failed')
}

const opening = new Map<string, Promise<boolean>>()

/** [관리자 권한으로 열기]. 여러 곳에서 함께 불러도 창은 하나 */
export function askOpen(serverId: string, path: string): Promise<boolean> {
  let waiting = opening.get(serverId)
  if (!waiting) {
    waiting = queued(serverId, path)
      .then((result) => result === true)
      .finally(() => opening.delete(serverId))
    opening.set(serverId, waiting)
  }
  return waiting
}

export const askSave = (serverId: string, target: SaveTarget): Promise<boolean> => queued(serverId, target.path, target).then((result) => result === true)

/** 관리자 권한으로 만들기·이름 바꾸기·붙여넣기·삭제. at은 하는 폴더 */
export const askWork = (serverId: string, work: WorkVerb, at: string): Promise<boolean> => queued(serverId, at, undefined, work).then((result) => result === true)

/** 관리자 권한으로 업로드·다운로드 */
export const askTransfer = (serverId: string, direction: 'upload' | 'download', target: TransferTarget): Promise<TransferChoice> =>
  queued(serverId, target.items[0] ?? '', undefined, direction, target).then((result) => (result === true ? 'admin' : result === false ? 'closed' : result))

/** 열린 포트의 [이름 보기]. 비밀번호를 기억하고 있으면 묻지 않고, 아니면 창을 띄운다. 끝나면(닫으면) 돌아온다 */
export function askPorts(serverId: string): Promise<void> {
  const mine = line.then(async () => {
    const asked = await api.overview.portNames(serverId)
    if (!asked.ok) return void notify({ tag: `sudo:${serverId}`, tone: 'warning', title: asked.message })
    if (asked.value === 'done') return
    await new Promise<void>((resolve) => {
      useSudo.setState({
        asking: {
          serverId,
          path: '',
          needsPassword: true,
          work: 'ports',
          unlock: (password) => api.overview.portUnlock(serverId, password),
          done: (ok) => {
            useSudo.setState({ asking: null })
            if (!ok) void api.overview.portCancel(serverId).catch(() => {})
            resolve()
          }
        }
      })
    })
  })
  line = mine.catch(() => {})
  return line as Promise<void>
}

/** 컨테이너 탭의 [비밀번호 입력]. 끝나면(닫으면) 돌아온다 */
export function askContainers(
  serverId: string,
  words?: ContainerAsk,
  unlock: (password: string) => Promise<Result<unknown>> = (password) => api.containers.unlock(serverId, password),
  cancel: () => Promise<void> = () => api.containers.cancel(serverId)
): Promise<boolean> {
  const mine = line.then(
    () =>
      new Promise<boolean>((resolve) => {
        useSudo.setState({
          asking: {
            serverId,
            path: '',
            needsPassword: true,
            work: 'containers',
            ...(words && { words }),
            unlock,
            done: (ok) => {
              useSudo.setState({ asking: null })
              if (!ok) void cancel().catch(() => {})
              resolve(ok)
            }
          }
        })
      })
  )
  line = mine.catch(() => {})
  return mine.catch(() => false)
}

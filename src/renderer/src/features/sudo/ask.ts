// 관리자 권한의 창을 띄우는 곳. 한 번에 하나만 띄운다. 비밀번호는 여기를 지나지 않는다(창의 칸에서 바로 main으로)
import { create } from 'zustand'
import { adminSaveAsksEachTime } from '../../../../shared/config/limits'
import { api } from '../../api'
import { notify } from '../../stores/notices'

export interface SaveTarget {
  path: string
  uid?: number
  mode: number
}

export type SudoAsk = {
  serverId: string
  /** 무엇을 여는지. 여럿이 함께 부르면 처음 것 */
  path: string
  needsPassword: boolean
  /** 저장이면 있다. 없으면 열기 */
  save?: SaveTarget
  done: (ok: boolean) => void
}

export const useSudo = create<{ asking: SudoAsk | null }>()(() => ({ asking: null }))

const unlocked = new Set<(serverId: string) => void>()
/** 비밀번호가 맞아서 관리자 권한을 쓸 수 있게 됐을 때. 거절됐던 것을 다시 읽는다 */
export const onUnlocked = (listener: (serverId: string) => void): void => void unlocked.add(listener)

let line: Promise<unknown> = Promise.resolve()

function queued(serverId: string, path: string, save?: SaveTarget): Promise<boolean> {
  const mine = line.then(async () => {
    const asks = await api.files.sudoAsks(serverId, save?.path)
    if (!asks.ok) {
      notify({ tag: `sudo:${serverId}`, tone: 'warning', title: asks.message })
      return false
    }
    const { password, confirmed } = asks.value
    // 열기는 비밀번호가 필요 없으면(앞의 창에서 받았다) 그대로 간다
    if (!password && (!save || (!adminSaveAsksEachTime && confirmed))) {
      if (!save) for (const listener of unlocked) listener(serverId)
      return true
    }
    return new Promise<boolean>((resolve) => {
      useSudo.setState({
        asking: {
          serverId,
          path,
          needsPassword: password,
          save,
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
  return mine.catch(() => false)
}

const opening = new Map<string, Promise<boolean>>()

/** [관리자 권한으로 열기]. 여러 곳에서 함께 불러도 창은 하나 */
export function askOpen(serverId: string, path: string): Promise<boolean> {
  let waiting = opening.get(serverId)
  if (!waiting) {
    waiting = queued(serverId, path).finally(() => opening.delete(serverId))
    opening.set(serverId, waiting)
  }
  return waiting
}

export const askSave = (serverId: string, target: SaveTarget): Promise<boolean> => queued(serverId, target.path, target)

// 컨테이너를 화면에 잇는다. 어느 창이 무엇을 보는지 알고, 보이는 창에만, 바뀐 것만 보낸다.
// watch가 없으면(기능 꺼짐) 아무것도 하지 않는다. Electron을 가져오지 않는다
import { EVENTS, INVOKE } from '../../shared/bridge/bridge'
import type { ContainersView, ContainersWatchKind } from '../../shared/models/containers'
import { sudoPasswordMaxChars } from '../config/serverFiles'
import type { ContainersWatch } from '../containers/watch'
import { createAsks } from './asks'
import { isId } from './validate'

export interface ContainerViewDeps {
  containers: () => ContainersWatch | undefined
  servers: () => string[]
  /** 창이 화면에 보인다(숨기거나 접지 않았다) */
  visible: (owner: number) => boolean
  send: (owner: number, channel: string, payload: unknown) => void
  /** 그 창에 포커스가 있고 사용자가 방금 눌렀다. main이 직접 본 입력으로만 */
  pressed: (owner: number) => boolean
}

const KINDS: readonly ContainersWatchKind[] = ['tab', 'summary']

export function createContainerViews({ containers, servers, visible, send, pressed }: ContainerViewDeps) {
  const asks = createAsks((id) => containers()?.cancel(id))
  /** 창 → "서버 id 종류" → 구독 */
  const watching = new Map<number, Map<string, { id: string; count: number; release: () => void }>>()
  /** 창 → 서버마다 마지막으로 보낸 것 */
  const sent = new Map<number, Map<string, string>>()
  const known = (id: unknown): id is string => isId(id) && servers().includes(id)
  const kindOf = (kind: unknown): kind is ContainersWatchKind => KINDS.includes(kind as ContainersWatchKind)
  const watched = (owner: number): Set<string> => new Set([...(watching.get(owner)?.values() ?? [])].map((entry) => entry.id))

  function remember(owner: number, id: string, view: ContainersView): boolean {
    const mine = sent.get(owner) ?? new Map<string, string>()
    sent.set(owner, mine)
    const text = JSON.stringify(view)
    if (mine.get(id) === text) return false
    mine.set(id, text)
    return true
  }

  function push(owner: number, id: string): void {
    const found = containers()
    if (!found || !visible(owner)) return
    const view = found.view(id)
    if (remember(owner, id, view)) send(owner, EVENTS.containersChanged, { id, view })
  }

  return {
    watch(owner: number, id: unknown, kind: unknown): ContainersView {
      const found = containers()
      if (!found || !known(id) || !kindOf(kind)) return {}
      const mine = watching.get(owner) ?? new Map<string, { id: string; count: number; release: () => void }>()
      watching.set(owner, mine)
      const key = `${id} ${kind}`
      const entry = mine.get(key)
      if (entry) entry.count++
      else mine.set(key, { id, count: 1, release: found.want(id, kind, () => visible(owner)) })
      const view = found.view(id)
      remember(owner, id, view)
      return view
    },

    unwatch(owner: number, id: unknown, kind: unknown): void {
      const mine = watching.get(owner)
      const key = `${String(id)} ${String(kind)}`
      const entry = isId(id) && kindOf(kind) ? mine?.get(key) : undefined
      if (!entry || --entry.count > 0) return
      entry.release()
      mine!.delete(key)
      if (!watched(owner).has(entry.id)) sent.get(owner)?.delete(entry.id)
    },

    /** 창이 새로 고쳐지거나 없어졌다 */
    closeOwner(owner: number): void {
      for (const { release } of watching.get(owner)?.values() ?? []) release()
      watching.delete(owner)
      sent.delete(owner)
      asks.closeOwner(owner)
    },

    /** 창을 숨기거나 접었거나 다시 보인다 */
    visibility(owner: number): void {
      for (const id of watched(owner)) {
        containers()?.poke(id)
        // 가려진 동안 보내지 않은 것
        push(owner, id)
      }
    },

    changed(id: string): void {
      for (const owner of watching.keys()) if (watched(owner).has(id)) push(owner, id)
    },

    async refresh(owner: number, id: unknown): Promise<void> {
      if (known(id)) await containers()?.refresh(id, pressed(owner))
    },

    // 줄바꿈이 있으면 sudo에는 앞의 것만 가고 남은 것이 다음 입력이 된다
    unlock(owner: number, id: unknown, password: unknown) {
      const found = containers()
      return found && known(id) && typeof password === 'string' && password.length > 0 && password.length <= sudoPasswordMaxChars && !/[\r\n\0]/.test(password)
        ? asks.track(owner, id, () => found.unlock(id, Buffer.from(password, 'utf8'), pressed(owner)))
        : { ok: false as const, code: 'failed', message: '할 수 없어요' }
    },

    cancel(id: unknown): void {
      if (known(id)) containers()?.cancel(id)
    }
  }
}

export type ContainerViews = ReturnType<typeof createContainerViews>

/** ipcMain에 올리는 모양 */
export const containerChannels = (views: ContainerViews, owner: number) =>
  ({
    [INVOKE.containersWatch]: (id: unknown, kind: unknown) => views.watch(owner, id, kind),
    [INVOKE.containersUnwatch]: (id: unknown, kind: unknown) => views.unwatch(owner, id, kind),
    [INVOKE.containersRefresh]: (id: unknown) => views.refresh(owner, id),
    [INVOKE.containersUnlock]: (id: unknown, password: unknown) => views.unlock(owner, id, password),
    [INVOKE.containersCancel]: (id: unknown) => views.cancel(id)
  }) satisfies Record<string, (...args: never[]) => unknown>

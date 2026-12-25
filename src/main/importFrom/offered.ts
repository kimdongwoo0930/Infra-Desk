// 화면에 보여준 ssh config의 경로. 화면이 되돌려 보낸 키·agent 경로는 여기 있는 것만 받는다.
// 메모리에만 두고 창마다 따로다. 다시 읽으면 바뀐다
import type { DraftAuth } from '../../shared/models/server'
import { offeredPathsMax } from '../config/importFrom'
import type { SshConfigList } from '../../shared/models/importFrom'

interface Offer {
  keys: Set<string>
  /** agent의 소켓과 공개키를 짝으로. 하나를 빼거나 다른 서버의 것과 섞으면 내밀 키가 달라진다 */
  agents: Set<string>
}

const add = (set: Set<string>, value: string): void => {
  if (set.size < offeredPathsMax) set.add(value)
}

const pair = ({ identityAgent, publicKey }: { identityAgent?: string; publicKey?: string }): string =>
  JSON.stringify([identityAgent ?? null, publicKey ?? null])

export function createOffered() {
  const byOwner = new Map<number, Offer>()
  /** 창을 닫거나 새로 고친 횟수 */
  const eras = new Map<number, number>()
  const era = (owner: number): number => eras.get(owner) ?? 0

  return {
    /** readSshConfig의 결과. 그 창의 앞의 것은 버린다. 추가할 수 없는 서버의 것은 담지 않는다 */
    remember(owner: number, { hosts }: SshConfigList): void {
      const offer: Offer = { keys: new Set(), agents: new Set() }
      for (const { auth, blocked } of hosts) {
        if (blocked) continue
        if (auth.kind === 'key') add(offer.keys, auth.path)
        if (auth.kind === 'agent') add(offer.agents, pair(auth))
      }
      byOwner.set(owner, offer)
    },
    /** 화면이 보낸 인증에 경로가 있으면 이 창에 보여준 것인지. 경로 없는 agent는 직접 입력과 같아서 받는다 */
    allows(owner: number, auth: DraftAuth): boolean {
      if (auth.kind === 'key-path') return byOwner.get(owner)?.keys.has(auth.path) === true
      if (auth.kind !== 'agent' || (auth.identityAgent === undefined && auth.publicKey === undefined)) return true
      return byOwner.get(owner)?.agents.has(pair(auth)) === true
    },
    /** 읽기를 시작할 때 부른다. 돌려준 함수는 그 창이 아직 살아 있을 때만 적는다 */
    opener(owner: number): (list: SshConfigList) => void {
      const started = era(owner)
      return (list) => {
        if (era(owner) === started) this.remember(owner, list)
      }
    },
    /** 창을 닫거나 새로 고치면 달라진다 */
    era,
    forget(owner: number): void {
      eras.set(owner, era(owner) + 1)
      byOwner.delete(owner)
    },
    clear(): void {
      for (const owner of byOwner.keys()) this.forget(owner)
    }
  }
}

export type Offered = ReturnType<typeof createOffered>

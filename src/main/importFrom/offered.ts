// 화면에 보여준 ssh config의 경로. 화면이 되돌려 보낸 키·agent 경로는 여기 있는 것만 받는다.
// 메모리에만 두고 창마다 따로다. 다시 읽으면 바뀐다
import type { DraftAuth } from '../../shared/models/server'
import { offeredPathsMax } from '../config/importFrom'
import type { SshConfigList } from './sshConfig/types'

interface Offer {
  keys: Set<string>
  agents: Set<string>
  publicKeys: Set<string>
}

const add = (set: Set<string>, value: string | undefined): void => {
  if (value !== undefined && set.size < offeredPathsMax) set.add(value)
}

export function createOffered() {
  const byOwner = new Map<number, Offer>()

  return {
    /** readSshConfig의 결과. 그 창의 앞의 것은 버린다. 추가할 수 없는 서버의 것은 담지 않는다 */
    remember(owner: number, { hosts }: SshConfigList): void {
      const offer: Offer = { keys: new Set(), agents: new Set(), publicKeys: new Set() }
      for (const { auth, blocked } of hosts) {
        if (blocked) continue
        if (auth.kind === 'key') add(offer.keys, auth.path)
        if (auth.kind === 'agent') {
          add(offer.agents, auth.identityAgent)
          add(offer.publicKeys, auth.publicKey)
        }
      }
      byOwner.set(owner, offer)
    },
    /** 화면이 보낸 인증에 경로가 있으면 이 창에 보여준 것인지 */
    allows(owner: number, auth: DraftAuth): boolean {
      if (auth.kind === 'key-path') return byOwner.get(owner)?.keys.has(auth.path) === true
      if (auth.kind === 'agent' && auth.identityAgent !== undefined) return byOwner.get(owner)?.agents.has(auth.identityAgent) === true
      return true
    },
    /** 공개키 경로. 화면 조각에서 인증 타입에 실리면 allows가 함께 본다 */
    allowsPublicKey: (owner: number, path: string): boolean => byOwner.get(owner)?.publicKeys.has(path) === true,
    forget: (owner: number): void => void byOwner.delete(owner),
    clear: (): void => byOwner.clear()
  }
}

export type Offered = ReturnType<typeof createOffered>

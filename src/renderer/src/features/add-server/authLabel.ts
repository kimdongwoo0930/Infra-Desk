import type { DraftAuth, SshKey } from '../../../../shared/models'
import { agentLabel } from '../../../../shared/rules/agentName'
import { shown } from '../../../../shared/rules/text'

/** '키 파일 · oci-db' */
export function authLabel(auth: DraftAuth, keys: SshKey[]): string {
  switch (auth.kind) {
    case 'key':
      return `키 파일 · ${keys.find((k) => k.id === auth.keyId)?.name ?? ''}`
    case 'key-path':
      return `키 파일 · ${shown(auth.path)}`
    case 'agent':
      return agentLabel(auth)
    case 'password':
      return '비밀번호'
    case 'tailscale-ssh':
      return 'Tailscale SSH'
  }
}

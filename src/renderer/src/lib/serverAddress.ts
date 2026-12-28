// 창에서 어느 서버인지 말할 때: 이름 · 사용자@주소
import type { Server } from '../../../shared/models'
import { sshDefaultPort } from '../../../shared/config/limits'
import { revealed } from '../../../shared/rules/text'

export function serverLabel(server: Server | undefined): string {
  if (!server) return ''
  const { name, user, host, port } = server
  return revealed(`${name} · ${user}@${host.includes(':') ? `[${host}]` : host}${port === sshDefaultPort ? '' : `:${port}`}`)
}

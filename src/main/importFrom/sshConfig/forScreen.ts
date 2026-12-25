// 읽은 목록을 화면에 넘길 모양으로. 접속에 쓰는 값에 안 보이는 문자가 있으면 고쳐 쓰지 않고 추가할 수 없게 한다
import type { ImportAuth, ImportHost, SshConfigList } from '../../../shared/models/importFrom'
import { textMaxChars } from '../../../shared/config/limits'
import { printable } from '../../system/printable'

const WRONG = { reason: 'invalid', message: '쓸 수 없는 글자가 있어요' } as const

const paths = (auth: ImportAuth): string[] =>
  auth.kind === 'key' ? [auth.path] : auth.kind === 'agent' ? [auth.identityAgent ?? '', auth.publicKey ?? ''] : []

function cleanAuth(auth: ImportAuth): ImportAuth {
  if (auth.kind === 'key') return { kind: 'key', path: printable(auth.path) }
  if (auth.kind !== 'agent') return auth
  const { identityAgent, publicKey } = auth
  return { kind: 'agent', ...(identityAgent && { identityAgent: printable(identityAgent) }), ...(publicKey && { publicKey: printable(publicKey) }) }
}

function cleanHost(host: ImportHost): ImportHost {
  const used = [host.alias, host.host, host.user, ...paths(host.auth)]
  const hidden = used.some((value) => value !== printable(value))
  return {
    ...host,
    alias: printable(host.alias).slice(0, textMaxChars),
    host: printable(host.host),
    user: printable(host.user),
    auth: cleanAuth(host.auth),
    ...(hidden && !host.blocked && { blocked: WRONG })
  }
}

export function forScreen({ hosts, skippedMatches, unread, truncated }: SshConfigList): SshConfigList {
  return {
    hosts: hosts.map(cleanHost),
    skippedMatches: skippedMatches.map(printable),
    unread: unread.map((file) => ({ ...file, path: printable(file.path) })),
    truncated
  }
}

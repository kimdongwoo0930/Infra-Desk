// servers.json: 서버와 그룹
import { join } from 'node:path'
import type { Server, ServerAuth, ServerGroup } from '../../shared/models/server'
import { isTailscaleName, type ServerData } from '../../shared/rules/serverRules'
import { isRecord, JsonDoc, type Raw, type WriteText } from './jsonDoc'
import { list, text, whole } from './parse'
import { portMax, portMin } from '../../shared/config/limits'

export const DEFAULT_GROUP: ServerGroup = { id: 'default', name: '기본', order: 0, isDefault: true, collapsed: false }

function parseGroup(raw: Raw): ServerGroup | null {
  const id = text(raw['id'])
  const name = text(raw['name'])
  const order = whole(raw['order'])
  const { isDefault, collapsed } = raw
  if (!id || !name || order === null || typeof isDefault !== 'boolean' || typeof collapsed !== 'boolean') return null
  return { id, name, order, isDefault, collapsed }
}

function parseAuth(raw: unknown): ServerAuth | null {
  if (!isRecord(raw)) return null
  switch (raw['kind']) {
    case 'key': {
      const keyId = text(raw['keyId'])
      return keyId ? { kind: 'key', keyId } : null
    }
    case 'agent': {
      const identityAgent = text(raw['identityAgent'])
      const publicKey = text(raw['publicKey'])
      // 적혀 있는데 못 읽으면 agent의 모든 키로 넓히지 않고 파일이 잘못된 것으로 본다
      if (raw['publicKey'] !== undefined && !publicKey) return null
      // 따로 정한 agent가 기본 agent로 바뀌지 않게
      if (raw['identityAgent'] !== undefined && !identityAgent) return null
      return { kind: 'agent', ...(identityAgent && { identityAgent }), ...(publicKey && { publicKey }) }
    }
    case 'password':
      // 저장돼 있는지는 secrets.json을 보고 정한다
      return { kind: 'password', saved: raw['saved'] === true }
    case 'tailscale-ssh':
      return { kind: 'tailscale-ssh' }
    default:
      return null
  }
}

function parseServer(raw: Raw): Server | null {
  const id = text(raw['id'])
  const name = text(raw['name'])
  const groupId = text(raw['groupId'])
  const host = text(raw['host'])
  const user = text(raw['user'])
  const order = whole(raw['order'])
  const port = whole(raw['port'])
  const auth = parseAuth(raw['auth'])
  const source = raw['source']
  if (!id || !name || !groupId || !host || !user || order === null || port === null || !auth) return null
  if (port < portMin || port > portMax) return null
  if (source !== 'manual' && source !== 'ssh-config' && source !== 'tailscale') return null
  if (typeof raw['viaTailscale'] !== 'boolean') return null
  // 적힌 값을 믿지 않고 다시 정한다. 예전에는 100.으로 시작하면 모두 Tailscale로 적었다.
  // Tailscale에서 가져온 것은 편집에서 다른 주소로 바꿨으면(적힌 값이 false) 되돌리지 않는다
  const viaTailscale = isTailscaleName(host) || (source === 'tailscale' && raw['viaTailscale'])
  const server: Server = { id, name, groupId, order, host, port, user, auth, source, viaTailscale }

  const hostKey = raw['hostKey']
  if (hostKey !== undefined) {
    if (!isRecord(hostKey)) return null
    const type = text(hostKey['type'])
    const fingerprint = text(hostKey['fingerprint'])
    const trustedAt = whole(hostKey['trustedAt'])
    if (!type || !fingerprint || trustedAt === null) return null
    server.hostKey = { type, fingerprint, trustedAt }
  }
  // 알려 주는 데만 쓰는 것이라 깨졌으면 그 칸만 버린다
  const previous = raw['previousKey']
  if (!server.hostKey && isRecord(previous)) {
    const type = text(previous['type'])
    const fingerprint = text(previous['fingerprint'])
    if (type && fingerprint) server.previousKey = { type, fingerprint }
  }
  return server
}

function parse(raw: Raw): ServerData | null {
  const groups = list(raw['groups'], parseGroup)
  const servers = list(raw['servers'], parseServer)
  if (!groups || !servers) return null
  const fallback = groups.filter((g) => g.isDefault)
  if (fallback.length !== 1) return null
  // 없는 그룹을 가리키면 기본 그룹에 보여준다
  const ids = new Set(groups.map((g) => g.id))
  for (const server of servers) if (!ids.has(server.groupId)) server.groupId = fallback[0]!.id
  return { groups, servers }
}

export const serverDoc = (dir: string, write?: WriteText): JsonDoc<ServerData> =>
  new JsonDoc<ServerData>({
    path: join(dir, 'servers.json'),
    version: 1,
    parse,
    serialize: (data) => data,
    fallback: () => ({ groups: [{ ...DEFAULT_GROUP }], servers: [] }),
    write
  })

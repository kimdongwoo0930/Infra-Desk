// 서버와 그룹의 검사와 순서 규칙. main과 가짜 구현이 같이 쓴다. 받은 객체를 직접 고친다
import type { Result } from '../models/result'
import type { Server, ServerDraft, ServerGroup } from '../models/server'
import { hostMaxChars, nameMaxChars, portMax, portMin, userMaxChars } from '../config/limits'

export interface ServerData {
  groups: ServerGroup[]
  servers: Server[]
}

export type Failure = { ok: false; code: string; message: string }

export const fail = (code: string, message: string): Failure => ({ ok: false, code, message })

/** 이름은 앞뒤 공백과 대소문자를 빼고 비교한다 */
export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Tailscale의 MagicDNS 이름이거나 Tailscale이 나눠 주는 주소(100.64.0.0/10, fd7a:115c:a1e0::/48)인지. 다른 100.x는 바깥 주소다 */
export function isTailscaleName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (name.endsWith('.ts.net')) return true
  // IPv6는 [ ]로 감싸거나 IPv4를 담은 모양(::ffff:)으로도 온다
  const ip = name.replace(/^\[(.*)\]$/, '$1').replace(/^::ffff:(?=\d)/, '')
  if (/^fd7a:115c:a1e0:/.test(ip)) return true
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)?.slice(1).map(Number)
  return !!parts && parts.every((n) => n <= 255) && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127
}

const isControl = /[\p{Cc}]/u

function checkWord(value: string, code: string, empty: string, max: number): Failure | null {
  if (!value.trim()) return fail(code, empty)
  if (/\s/.test(value)) return fail(code, '빈칸 없이 넣어주세요')
  if (isControl.test(value)) return fail(code, '쓸 수 없는 글자가 있어요')
  // ssh 같은 명령에 넘기면 옵션으로 읽힌다
  if (value.startsWith('-')) return fail(code, '-로 시작할 수 없어요')
  if (value.length > max) return fail(code, `${max}자까지예요`)
  return null
}

const addressOf = ({ host, port }: { host: string; port: number }): string =>
  `${host.trim().toLowerCase().replace(/\.$/, '')} ${port}`

export const sameAddress = (a: { host: string; port: number }, b: { host: string; port: number }): boolean =>
  addressOf(a) === addressOf(b)

/** 접속에 쓰는 주소·사용자·포트 */
export function checkTarget({ host, user, port }: Pick<ServerDraft, 'host' | 'user' | 'port'>): Failure | null {
  const word =
    checkWord(host, 'invalid-host', '주소를 넣어주세요', hostMaxChars) ?? checkWord(user, 'invalid-user', '사용자를 넣어주세요', userMaxChars)
  if (word) return word
  if (!Number.isInteger(port) || port < portMin || port > portMax) return fail('invalid-port', '1~65535 사이 숫자를 넣어주세요')
  return null
}

export function checkDraft(data: ServerData, draft: ServerDraft, hasKey: (id: string) => boolean): Failure | null {
  const name = draft.name.trim()
  if (!name) return fail('invalid-name', '서버 이름을 넣어주세요')
  if (name.length > nameMaxChars) return fail('invalid-name', `이름은 ${nameMaxChars}자까지예요`)
  if (isControl.test(name)) return fail('invalid-name', '쓸 수 없는 글자가 있어요')
  if (data.servers.some((s) => sameName(s.name, name))) return fail('duplicate-name', '같은 이름의 서버가 있어요')
  const target = checkTarget(draft)
  if (target) return target
  if (!data.groups.some((g) => g.id === draft.groupId)) return fail('invalid-group', '그룹을 골라주세요')
  const { auth } = draft
  // 안 보낸 것(나중에 물어봄)은 괜찮고, 빈 칸을 저장하는 것은 막는다
  if (auth.kind === 'password' && draft.password === '') return fail('invalid-password', '비밀번호를 넣어주세요')
  if ((auth.kind === 'key' && !hasKey(auth.keyId)) || (auth.kind === 'key-path' && !auth.path)) {
    return fail('invalid-key', '키를 골라주세요')
  }
  return null
}

export const serversOf = (data: ServerData, groupId: string): Server[] =>
  data.servers.filter((s) => s.groupId === groupId).sort((a, b) => a.order - b.order)

const renumber = (items: { order: number }[]): void => items.forEach((item, i) => (item.order = i))

export function moveServer(data: ServerData, id: string, groupId: string, order: number): Failure | null {
  const server = data.servers.find((s) => s.id === id)
  if (!server || !data.groups.some((g) => g.id === groupId)) return fail('not-found', '서버나 그룹이 없어요')
  const from = server.groupId
  const target = serversOf(data, groupId).filter((s) => s !== server)
  target.splice(order, 0, server)
  server.groupId = groupId
  renumber(target)
  if (from !== groupId) renumber(serversOf(data, from))
  return null
}

export function removeServer(data: ServerData, id: string): Failure | null {
  const server = data.servers.find((s) => s.id === id)
  if (!server) return fail('not-found', '서버가 없어요')
  data.servers = data.servers.filter((s) => s !== server)
  renumber(serversOf(data, server.groupId))
  return null
}

function checkGroupName(data: ServerData, name: string, self?: ServerGroup): Failure | null {
  if (!name) return fail('invalid-name', '그룹 이름을 넣어주세요')
  if (name.length > nameMaxChars) return fail('invalid-name', `이름은 ${nameMaxChars}자까지예요`)
  if (isControl.test(name)) return fail('invalid-name', '쓸 수 없는 글자가 있어요')
  if (data.groups.some((g) => g !== self && sameName(g.name, name))) {
    return fail('duplicate-name', '같은 이름의 그룹이 있어요')
  }
  return null
}

export function createGroup(data: ServerData, name: string, id: string): Result<ServerGroup> {
  const trimmed = name.trim()
  const error = checkGroupName(data, trimmed)
  if (error) return error
  const group = { id, name: trimmed, order: data.groups.length, isDefault: false, collapsed: false }
  data.groups.push(group)
  return { ok: true, value: group }
}

export function renameGroup(data: ServerData, id: string, name: string): Failure | null {
  const group = data.groups.find((g) => g.id === id)
  if (!group) return fail('not-found', '그룹이 없어요')
  const trimmed = name.trim()
  const error = checkGroupName(data, trimmed, group)
  if (error) return error
  group.name = trimmed
  return null
}

/** 서버는 기본 그룹의 끝으로 */
export function removeGroup(data: ServerData, id: string): Failure | null {
  const group = data.groups.find((g) => g.id === id)
  if (!group) return fail('not-found', '그룹이 없어요')
  if (group.isDefault) return fail('default-group', '기본 그룹은 지울 수 없어요')
  const fallback = data.groups.find((g) => g.isDefault)!
  let order = serversOf(data, fallback.id).length
  for (const server of serversOf(data, id)) {
    server.groupId = fallback.id
    server.order = order++
  }
  data.groups = data.groups.filter((g) => g !== group).sort((a, b) => a.order - b.order)
  renumber(data.groups)
  return null
}

export function setCollapsed(data: ServerData, id: string, collapsed: boolean): Failure | null {
  const group = data.groups.find((g) => g.id === id)
  if (!group) return fail('not-found', '그룹이 없어요')
  group.collapsed = collapsed
  return null
}

/** 안내가 달라지는 주소의 종류 */
export type AddressKind = 'local' | 'lan' | 'tailscale' | 'public'

/** address는 IP, host는 사용자가 적은 것 */
export function addressKind(host: string, address: string): AddressKind {
  const ip = address.toLowerCase().replace(/^::ffff:(?=\d)/, '')
  // 아래의 사설 대역(fc00::/7)보다 먼저 본다
  if (isTailscaleName(host) || isTailscaleName(ip)) return 'tailscale'
  if (ip === '::1' || ip.startsWith('127.')) return 'local'
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return 'lan'
  if (/^(fe[89ab]|f[cd])[0-9a-f]{0,2}:/.test(ip)) return 'lan'
  return 'public'
}

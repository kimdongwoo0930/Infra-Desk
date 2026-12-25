// 서버 편집에서 고친 값과 원래 값의 비교. React와 api를 가져오지 않는다 (시험에서 바로 부른다)
import type { DraftAuth, Server, ServerAuth, ServerDraft, ServerStatus } from '../../../../shared/models'
import { nameMaxChars, portMax, portMin } from '../../../../shared/config/limits'
import type { AuthKind } from '../server-form/authKind'

/** 고친 칸만 담는다. 안 고친 칸은 다른 곳에서 바뀌면(그룹 옮기기) 따라간다 */
export interface EditPatch {
  name?: string
  groupId?: string
  host?: string
  port?: string
  user?: string
  authKind?: AuthKind
  keyId?: string
  password?: string
}

export interface EditValues {
  name: string
  groupId: string
  host: string
  port: string
  user: string
  authKind: AuthKind
  keyId: string
  password: string
}

/** 키를 쓰지 않던 서버가 키 파일로 바꾸면 firstKey */
export function valuesOf(server: Server, patch: EditPatch, firstKey = ''): EditValues {
  return {
    name: server.name,
    groupId: server.groupId,
    host: server.host,
    port: String(server.port),
    user: server.user,
    authKind: server.auth.kind,
    keyId: server.auth.kind === 'key' ? server.auth.keyId : firstKey,
    password: '',
    ...patch
  }
}

export interface Changes {
  name: boolean
  group: boolean
  host: boolean
  port: boolean
  user: boolean
  method: boolean
  key: boolean
  password: boolean
}

export function changesOf(server: Server, values: EditValues): Changes {
  const method = values.authKind !== server.auth.kind
  return {
    name: values.name.trim() !== server.name,
    group: values.groupId !== server.groupId,
    host: values.host.trim() !== server.host,
    port: values.port.trim() !== String(server.port),
    user: values.user.trim() !== server.user,
    method,
    key: !method && server.auth.kind === 'key' && values.keyId !== server.auth.keyId,
    password: values.authKind === 'password' && values.password !== ''
  }
}

/** none: 바꾼 것 없음, simple: 이름·그룹만, connection: 접속 정보 */
export function modeOf(changes: Changes): 'none' | 'simple' | 'connection' {
  const { name, group, ...login } = changes
  if (Object.values(login).some(Boolean)) return 'connection'
  return name || group ? 'simple' : 'none'
}

/** 비밀번호 칸의 안내. 저장해 둔 것이 없으면 undefined */
export function passwordNote(server: Server, values: EditValues): string | undefined {
  if (server.auth.kind !== 'password' || !server.auth.saved || values.authKind !== 'password') return undefined
  const { host, port, user } = changesOf(server, values)
  return host || port || user ? '접속 정보가 바뀌어서 다시 넣어야 해요' : '저장돼 있어요 · 바꿀 때만 넣어요'
}

/** main에 보낼 값. 비밀번호는 새로 적었을 때만 넣는다 */
export function draftOf(server: Server, values: EditValues): ServerDraft {
  const auth: DraftAuth =
    values.authKind === 'key'
      ? { kind: 'key', keyId: values.keyId }
      : values.authKind === 'password'
        ? { kind: 'password', saved: false }
        : // ssh config에서 가져온 agent의 소켓과 공개 키는 그대로 이어 쓴다
          values.authKind === 'agent' && server.auth.kind === 'agent'
          ? server.auth
          : { kind: values.authKind }
  return {
    name: values.name.trim(),
    groupId: values.groupId,
    host: values.host.trim(),
    port: Number(values.port.trim()),
    user: values.user.trim(),
    auth,
    source: server.source,
    ...(values.authKind === 'password' && values.password && { password: values.password })
  }
}

export type EditField = 'name' | 'group' | 'host' | 'port' | 'user' | 'method' | 'password' | 'key'
export const EDIT_FIELDS: EditField[] = ['name', 'group', 'host', 'port', 'user', 'method', 'password', 'key']

export function validateEdit(values: EditValues, others: Pick<Server, 'name'>[]): Partial<Record<EditField, string>> {
  const errors: Partial<Record<EditField, string>> = {}
  const name = values.name.trim()
  if (!name) errors.name = '서버 이름을 넣어주세요'
  else if (name.length > nameMaxChars) errors.name = `이름은 ${nameMaxChars}자까지예요`
  else if (others.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) errors.name = '같은 이름의 서버가 있어요'
  for (const [field, label] of [['host', '주소를'], ['user', '사용자를']] as const) {
    const value = values[field].trim()
    if (!value) errors[field] = `${label} 넣어주세요`
    else if (/\s/.test(value)) errors[field] = '빈칸 없이 넣어주세요'
  }
  const port = values.port.trim()
  if (!/^\d+$/.test(port) || Number(port) < portMin || Number(port) > portMax) errors.port = '1~65535 사이 숫자를 넣어주세요'
  if (values.authKind === 'key' && !values.keyId) errors.key = '키를 추가해 주세요'
  return errors
}

export interface AuthFailure {
  detail: string
  /** 할 일 한 줄 */
  todo: string
  field: EditField
}

const TODO: Record<AuthKind, [todo: string, field: EditField]> = {
  key: ['다른 키를 고르거나 새 키를 추가한 뒤 연결을 확인하세요', 'key'],
  password: ['비밀번호를 다시 넣고 연결을 확인하세요', 'password'],
  agent: ['ssh-agent에 등록한 키를 확인한 뒤 연결을 확인하세요', 'method'],
  // Tailscale SSH는 키가 없어서 거절의 까닭이 사용자 이름이나 tailnet 규칙이다
  'tailscale-ssh': ['사용자 이름을 확인한 뒤 연결을 확인하세요', 'user']
}

/** [인증 재설정]으로 열었을 때의 띠와 포커스 */
export function authFailureOf(server: Server, status: ServerStatus | undefined): AuthFailure | null {
  if (status?.kind !== 'auth-failed') return null
  const [todo, field] = TODO[server.auth.kind]
  return { detail: status.detail.replace(/\.$/, ''), todo, field }
}

/** 확인을 그만두면 갈 칸. 바꾼 첫 칸, 없으면 이름 */
export function firstChanged(server: Server, values: EditValues): EditField {
  const changes = changesOf(server, values)
  return EDIT_FIELDS.find((field) => changes[field]) ?? 'name'
}

/** ssh config에서 가져온 agent의 소켓이나 공개 키가 있으면 그 설정 */
export function agentPair(auth: ServerAuth): Extract<ServerAuth, { kind: 'agent' }> | undefined {
  return auth.kind === 'agent' && (auth.identityAgent !== undefined || auth.publicKey !== undefined) ? auth : undefined
}

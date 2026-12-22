import type { InfraDeskApi } from '../../../shared/api'
import { NAME_MAX, type Server, type ServerDraft, type ServerStatus } from '../../../shared/models'
import { AUTH_FAILURE } from './check'
import { isOfflineDevice, isTailscaleHost, tailscaleChannel } from './importFrom'
import { keyIdForPath } from './keys'
import { retryLater } from './retry'
import { CHANGED_KEY_HOST, failureFor } from './rules'
import { DEFAULT_GROUP_ID, makeDetail, toPoint } from './seed'
import { getSettings } from './settings'
import {
  delay,
  fail,
  listChannel,
  newId,
  ok,
  sameName,
  setStatus,
  state,
  statusChannel,
  emitAll
} from './store'
import { FIRST_CHECK_MS, MINUTE } from './timing'

function validate(draft: ServerDraft) {
  const name = draft.name.trim()
  if (!name) return fail('invalid-name', '서버 이름을 넣어주세요')
  if (name.length > NAME_MAX) return fail('invalid-name', `이름은 ${NAME_MAX}자까지예요`)
  if (state.servers.some((s) => sameName(s.name, name))) return fail('duplicate-name', '같은 이름의 서버가 있어요')
  if (!draft.host.trim()) return fail('invalid-host', '주소를 넣어주세요')
  if (/\s/.test(draft.host)) return fail('invalid-host', '빈칸 없이 넣어주세요')
  if (!draft.user.trim()) return fail('invalid-user', '사용자를 넣어주세요')
  if (/\s/.test(draft.user)) return fail('invalid-user', '빈칸 없이 넣어주세요')
  if (!Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535) {
    return fail('invalid-port', '1~65535 사이 숫자를 넣어주세요')
  }
  if (!state.groups.some((g) => g.id === draft.groupId)) return fail('invalid-group', '그룹을 골라주세요')
  const { auth } = draft
  // 안 보낸 것(나중에 물어봄)은 괜찮고, 빈 칸을 저장하는 것은 막는다
  if (auth.kind === 'password' && draft.password === '') {
    return fail('invalid-password', '비밀번호를 넣어주세요')
  }
  if ((auth.kind === 'key' && !state.keys.some((k) => k.id === auth.keyId)) || (auth.kind === 'key-path' && !auth.path)) {
    return fail('invalid-key', '키를 골라주세요')
  }
  return null
}

/** 확인하지 않고 저장한 서버가 나중에 갖게 되는 상태 */
function statusFor(server: Server): ServerStatus {
  const failure = failureFor(server.host, server.port)
  const now = Date.now()
  if (server.host === CHANGED_KEY_HOST) {
    return { kind: 'auth-failed', since: now, reason: 'host-key', message: '호스트 키가 전과 달라서 연결을 막았어요' }
  }
  if (failure === 'auth') {
    return { kind: 'auth-failed', since: now, reason: 'auth', message: AUTH_FAILURE[server.auth.kind].detail }
  }
  if (failure) {
    const reason = failure === 'port' ? 'timeout' : failure
    return { kind: 'unreachable', since: now, reason, nextCheckAt: now + MINUTE }
  }
  return { kind: 'connected' }
}

function connect(id: string): void {
  const detail = makeDetail(id, Date.now(), false)
  detail.history = detail.snapshot ? [toPoint(detail.snapshot, detail.snapshot.readAt, getSettings().monitoring.normalMin)] : []
  state.details[id] = detail
}

const unread = () => ({ snapshot: null, base: null, history: [], attempts: [], failures: 0 })

/** 아직 한 번도 읽지 않은 서버를 처음 확인한 결과를 반영한다 */
export function firstRead(server: Server): void {
  const status = statusFor(server)
  if (status.kind === 'connected') connect(server.id)
  else state.details[server.id] = unread()
  setStatus(server.id, status)
  if (status.kind === 'unreachable') {
    retryLater(server.id, Date.now())
    // 첫 실패 기록과 다음 확인 시각까지 담아서 다시 알린다
    setStatus(server.id, state.statuses[server.id]!)
  }
}

const groupServers = (groupId: string): Server[] =>
  state.servers.filter((s) => s.groupId === groupId).sort((a, b) => a.order - b.order)

export const servers: InfraDeskApi['servers'] = {
  async list() {
    await delay()
    return structuredClone(state.servers)
  },
  changed: (cb) => listChannel.subscribe(() => cb()),
  statuses: (cb) => statusChannel.subscribe(cb),

  async save(draft, checkId) {
    await delay()
    const error = validate(draft)
    if (error) return error
    if (checkId && state.checks.get(checkId)?.check.steps.some((s) => s.changedKey)) {
      return fail('host-key-changed', '전에 신뢰한 키와 달라서 저장하지 않았어요')
    }

    // 비밀번호는 여기서 버린다. 저장하지도 기록하지도 않는다
    const { password, ...rest } = draft
    const auth: Server['auth'] =
      rest.auth.kind === 'password'
        ? { kind: 'password', saved: password !== undefined }
        : rest.auth.kind === 'key-path'
          ? { kind: 'key', keyId: keyIdForPath(rest.auth.path) }
          : rest.auth
    const server: Server = {
      ...rest,
      auth,
      id: newId('server'),
      name: rest.name.trim(),
      order: groupServers(rest.groupId).length,
      viaTailscale: rest.source === 'tailscale' || isTailscaleHost(rest.host)
    }

    const check = checkId ? state.checks.get(checkId)?.check : undefined
    const checked =
      check?.result === 'ok' && check.draft.host === server.host && check.draft.port === server.port &&
      check.draft.user === server.user
    if (checked && check.hostKey) server.hostKey = { ...check.hostKey, trustedAt: Date.now() }

    // 내 Tailscale이 꺼져 있으면 서버 탓이 아니다. 꺼진 Tailscale 기기는 확인할 것도 없이 응답 없음
    const tailscaleOff = !checked && server.viaTailscale && !state.tailscaleRunning
    const offline = !checked && !tailscaleOff && server.source === 'tailscale' && isOfflineDevice(server.host)
    const first: ServerStatus = checked
      ? { kind: 'connected' }
      : tailscaleOff
        ? { kind: 'tailscale-off', since: Date.now() }
        : offline
          ? { kind: 'unreachable', since: Date.now(), reason: 'timeout', nextCheckAt: Date.now() + MINUTE }
          : { kind: 'checking' }
    state.servers.push(server)
    state.statuses = { ...state.statuses, [server.id]: first }
    if (checked) connect(server.id)
    if (tailscaleOff || offline) state.details[server.id] = unread()
    emitAll()
    tailscaleChannel.emit()

    if (first.kind === 'checking') {
      const target = state
      window.setTimeout(() => {
        if (target === state && state.servers.includes(server)) firstRead(server)
      }, FIRST_CHECK_MS)
    }
    return ok(structuredClone(server))
  },

  async move(id, groupId, order) {
    await delay()
    const server = state.servers.find((s) => s.id === id)
    if (!server || !state.groups.some((g) => g.id === groupId)) return fail('not-found', '서버나 그룹이 없어요')
    const from = server.groupId
    const target = groupServers(groupId).filter((s) => s !== server)
    target.splice(order, 0, server)
    server.groupId = groupId
    target.forEach((s, i) => (s.order = i))
    if (from !== groupId) groupServers(from).forEach((s, i) => (s.order = i))
    listChannel.emit()
    return ok(undefined)
  },

  async remove(id) {
    await delay()
    const server = state.servers.find((s) => s.id === id)
    if (!server) return fail('not-found', '서버가 없어요')
    state.servers = state.servers.filter((s) => s !== server)
    delete state.details[id]
    const { [id]: _removed, ...rest } = state.statuses
    state.statuses = rest
    groupServers(server.groupId).forEach((s, i) => (s.order = i))
    emitAll()
    tailscaleChannel.emit()
    return ok(undefined)
  },

  async recheck(id) {
    const before = state.statuses[id]
    // Tailscale이 꺼져 있으면 서버 탓이 아니라서 확인하지 않는다
    if (!before || before.kind === 'checking' || before.kind === 'tailscale-off') return
    const target = state
    setStatus(id, { kind: 'checking' })
    await delay(FIRST_CHECK_MS)
    if (target !== state || !state.statuses[id]) return
    setStatus(id, before)
    const detail = state.details[id]
    if (before.kind === 'unreachable' && detail) {
      // 직접 누른 것이라 간격은 처음부터 다시
      detail.failures = 0
      retryLater(id, Date.now())
      setStatus(id, state.statuses[id]!)
    }
  }
}

export const groups: InfraDeskApi['groups'] = {
  async list() {
    await delay()
    return structuredClone(state.groups)
  },

  async create(name) {
    await delay()
    const trimmed = name.trim()
    if (!trimmed) return fail('invalid-name', '그룹 이름을 넣어주세요')
    if (trimmed.length > NAME_MAX) return fail('invalid-name', `이름은 ${NAME_MAX}자까지예요`)
    if (state.groups.some((g) => sameName(g.name, trimmed))) return fail('duplicate-name', '같은 이름의 그룹이 있어요')
    const group = { id: newId('group'), name: trimmed, order: state.groups.length, isDefault: false, collapsed: false }
    state.groups.push(group)
    listChannel.emit()
    return ok(structuredClone(group))
  },

  async rename(id, name) {
    await delay()
    const group = state.groups.find((g) => g.id === id)
    const trimmed = name.trim()
    if (!group) return fail('not-found', '그룹이 없어요')
    if (!trimmed) return fail('invalid-name', '그룹 이름을 넣어주세요')
    if (trimmed.length > NAME_MAX) return fail('invalid-name', `이름은 ${NAME_MAX}자까지예요`)
    if (state.groups.some((g) => g !== group && sameName(g.name, trimmed))) {
      return fail('duplicate-name', '같은 이름의 그룹이 있어요')
    }
    group.name = trimmed
    listChannel.emit()
    return ok(undefined)
  },

  async remove(id) {
    await delay()
    const group = state.groups.find((g) => g.id === id)
    if (!group) return fail('not-found', '그룹이 없어요')
    if (group.isDefault) return fail('default-group', '기본 그룹은 지울 수 없어요')
    let order = groupServers(DEFAULT_GROUP_ID).length
    for (const server of groupServers(id)) {
      server.groupId = DEFAULT_GROUP_ID
      server.order = order++
    }
    state.groups = state.groups.filter((g) => g !== group)
    state.groups.forEach((g, i) => (g.order = i))
    listChannel.emit()
    return ok(undefined)
  }
}

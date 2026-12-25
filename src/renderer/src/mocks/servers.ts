import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { Server, ServerStatus } from '../../../shared/models'
import {
  checkDraft,
  createGroup,
  moveServer,
  removeGroup,
  removeServer,
  renameGroup,
  serversOf,
  setCollapsed
} from '../../../shared/rules/serverRules'
import { AUTH_FAILURE } from './check'
import { isOfflineDevice, isTailscaleHost, tailscaleChannel } from './importFrom'
import { keyIdForPath } from './keys'
import { retryLater } from './retry'
import { CHANGED_KEY_HOST, failureFor } from './rules'
import { KEY_BLOCKS, DOWN, makeDetail, toPoint } from './seed'
import { getSettings } from './settings'
import {
  delay,
  fail,
  listChannel,
  newId,
  ok,
  setStatus,
  state,
  statusChannel,
  readInfos,
  emitAll
} from './store'
import { FIRST_CHECK_MS, MINUTE } from './timing'

/** 확인하지 않고 저장한 서버가 나중에 갖게 되는 상태 */
function statusFor(server: Server): ServerStatus {
  const failure = failureFor(server.host, server.port)
  const now = Date.now()
  if (server.host === CHANGED_KEY_HOST) {
    return { kind: 'key-changed', since: now, reason: 'changed-app', ...KEY_BLOCKS['changed-app'] }
  }
  if (failure === 'auth') {
    return { kind: 'auth-failed', since: now, reason: 'auth', ...AUTH_FAILURE[server.auth.kind] }
  }
  if (failure) {
    const reason = failure === 'port' ? 'timeout' : failure
    return { kind: 'unreachable', since: now, reason, nextCheckAt: now + MINUTE, ...DOWN }
  }
  return { kind: 'connected', since: now }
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

export const servers: InfraDeskApi['servers'] = {
  async list() {
    await delay()
    return structuredClone(state.servers)
  },
  changed: (cb) => listChannel.subscribe(() => cb()),
  statuses: (cb) => statusChannel.subscribe(cb),
  infos: (cb) => statusChannel.subscribe(() => cb(readInfos())),

  async save(draft, checkId) {
    await delay()
    const error = checkDraft(state, draft, (id) => state.keys.some((k) => k.id === id))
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
      order: serversOf(state, rest.groupId).length,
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
      ? { kind: 'connected', since: Date.now() }
      : tailscaleOff
        ? { kind: 'tailscale-off', since: Date.now() }
        : offline
          ? { kind: 'unreachable', since: Date.now(), reason: 'timeout', nextCheckAt: Date.now() + MINUTE, ...DOWN }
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

  async update(id, draft, checkId) {
    await delay()
    const server = state.servers.find((s) => s.id === id)
    if (!server) return fail('not-found', '서버가 없어요')
    const others = { groups: state.groups, servers: state.servers.filter((s) => s !== server) }
    const error = checkDraft(others, draft, () => true)
    if (error) return error
    const checked = checkId ? state.checks.get(checkId)?.check : undefined
    const { password, source: _source, auth: drafted, ...rest } = draft
    const auth = drafted as Server['auth']
    const sameAddress = server.host === draft.host && server.port === draft.port
    const sameLogin = sameAddress && server.user === draft.user && JSON.stringify(server.auth) === JSON.stringify(auth)
    const keeps = password === undefined && sameAddress && server.user === draft.user && server.auth.kind === 'password' && server.auth.saved
    Object.assign(server, rest, { name: draft.name.trim() })
    server.auth = auth.kind === 'password' ? { kind: 'password', saved: keeps || password !== undefined } : auth
    if (!sameAddress) {
      server.viaTailscale = isTailscaleHost(draft.host)
      delete server.hostKey
    }
    if (checked?.hostKey && checked.steps.some((s) => s.id === 'host-key' && s.state === 'ok')) {
      server.hostKey ??= { ...checked.hostKey, trustedAt: Date.now() }
    }
    emitAll()
    tailscaleChannel.emit()
    if (checked?.result === 'ok') {
      connect(id)
      setStatus(id, { kind: 'connected', since: Date.now() })
    } else if (checked || !sameLogin || password !== undefined) {
      // 확인하지 않았거나 통과하지 못했으면 다시 읽는다
      firstRead(server)
    }
    return ok(structuredClone(server))
  },

  async move(id, groupId, order) {
    await delay()
    const error = moveServer(state, id, groupId, order)
    if (error) return error
    listChannel.emit()
    return ok(undefined)
  },

  async remove(id) {
    await delay()
    const error = removeServer(state, id)
    if (error) return error
    delete state.details[id]
    const { [id]: _removed, ...rest } = state.statuses
    state.statuses = rest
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
    const result = createGroup(state, name, newId('group'))
    if (!result.ok) return result
    listChannel.emit()
    return ok(structuredClone(result.value))
  },

  async rename(id, name) {
    await delay()
    const error = renameGroup(state, id, name)
    if (error) return error
    listChannel.emit()
    return ok(undefined)
  },

  async remove(id) {
    await delay()
    const error = removeGroup(state, id)
    if (error) return error
    listChannel.emit()
    return ok(undefined)
  },

  async setCollapsed(id, collapsed) {
    await delay()
    const error = setCollapsed(state, id, collapsed)
    if (error) return error
    listChannel.emit()
    return ok(undefined)
  }
}

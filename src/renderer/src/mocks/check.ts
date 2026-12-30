// 연결 확인 5단계 흉내. 문구는 AddHostKey, AddFail 화면
import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { CheckStep, CheckStepId, ConnectionCheck, Unsubscribe } from '../../../shared/models'
import { isTailscaleHost } from './importFrom'
import { CHANGED_KEY_HOST, failureFor, MISSING_KEY, needsTrust } from './rules'
import { getSettings } from './settings'
import { makeSnapshot } from './seed'
import { delay, fail, newId, ok, setStatus, state } from './store'
import { CHECK_STEP_MS, DAY } from './timing'

type CheckDraft = ConnectionCheck['draft']

const ORDER: CheckStepId[] = ['dns', 'port', 'host-key', 'auth', 'facts']
const watchers = new Map<string, Set<(c: ConnectionCheck) => void>>()

function emit(check: ConnectionCheck): void {
  watchers.get(check.id)?.forEach((cb) => cb(structuredClone(check)))
}

export const AUTH_FAILURE: Record<CheckDraft['auth']['kind'], { detail: string; hints: string[] }> = {
  key: {
    detail: '서버가 이 키를 받아주지 않았어요',
    hints: ['이 키가 서버의 authorized_keys에 있는지', '사용자 이름이 맞는지 (OCI Ubuntu는 ubuntu)']
  },
  'key-path': {
    detail: '서버가 이 키를 받아주지 않았어요',
    hints: ['이 키가 서버의 authorized_keys에 있는지', '사용자 이름이 맞는지 (OCI Ubuntu는 ubuntu)']
  },
  agent: {
    detail: '서버가 ssh-agent의 키를 받아주지 않았어요',
    hints: ['ssh-agent에 키가 등록돼 있는지 (ssh-add -l)', '그 공개 키가 서버의 authorized_keys에 있는지']
  },
  password: {
    detail: '비밀번호나 사용자 이름이 맞지 않아요',
    hints: ['비밀번호가 맞는지', '서버가 비밀번호 로그인을 허용하는지 (PasswordAuthentication)']
  },
  'tailscale-ssh': {
    detail: 'Tailscale SSH가 접속을 거절했어요',
    hints: ['서버에서 Tailscale SSH가 켜져 있는지 (tailscale up --ssh)', 'tailnet ACL이 이 사용자의 접속을 허용하는지']
  }
}

const RECEIVED_KEY = { type: 'ED25519', fingerprint: 'SHA256:Qm7xV2c9LrT0bH8kYp4N3sJw6EaZ1uFdG5oKiR2tXyA' }

function outcome(check: ConnectionCheck, id: CheckStepId): Omit<CheckStep, 'id'> {
  const { host, port, name, auth } = check.draft
  const failure = failureFor(host, port)
  const seconds = getSettings().servers.checkTimeoutSec
  switch (id) {
    case 'dns':
      if (!state.tailscaleRunning && (check.draft.source === 'tailscale' || isTailscaleHost(host))) {
        return { state: 'failed', reason: 'tailscale-off', detail: 'Tailscale이 꺼져 있어요', todo: ['Tailscale을 켜고 다시 확인해 주세요'] }
      }
      return failure === 'dns'
        ? { state: 'failed', down: true, detail: '주소를 찾을 수 없어요', hints: ['주소에 오타가 없는지', 'Tailscale 이름이면 Tailscale이 켜져 있는지'] }
        : { state: 'ok', detail: `${host} · 바로 찾음` }
    case 'port':
      return failure === 'port' || failure === 'refused'
        ? {
            state: 'failed',
            down: true,
            detail:
              failure === 'refused'
                ? `${port}번 포트가 연결을 거부했어요`
                : `${port}번 포트에 연결할 수 없어요 · ${seconds}초 동안 응답이 없었어요`,
            hints: [
              `OCI 보안 목록(Security List)에서 ${port}번 포트가 열려 있는지`,
              `서버 안의 방화벽(iptables, ufw)이 ${port}번을 막고 있지 않은지`,
              '인스턴스가 켜져 있고 주소가 바뀌지 않았는지'
            ]
          }
        : { state: 'ok', detail: `${port}번 포트 열림 · 38ms` }
    case 'host-key':
      check.hostKey = RECEIVED_KEY
      // 저장한 서버가 "지문 바뀜"이면 확인해도 바뀐 키가 나온다
      if (host === CHANGED_KEY_HOST || state.servers.some((s) => s.host === host && state.statuses[s.id]?.kind === 'key-changed')) {
        return {
          state: 'failed',
          detail: '전에 신뢰한 키와 달라서 연결을 막았어요',
          blocked: 'changed-app',
          verifyCommand: 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub',
          changedKey: {
            trusted: {
              type: 'ED25519',
              fingerprint: 'SHA256:Hn5cT2wQz8RmK4vBy1LpX7dNa0GfJ3sEu6WiC9oPkMt',
              trustedAt: Date.now() - 40 * DAY
            },
            received: RECEIVED_KEY
          }
        }
      }
      return needsTrust(host)
        ? { state: 'needs-trust', detail: '처음 연결하는 서버예요. 아래 지문이 서버의 것이 맞는지 확인해 주세요.', verifyCommand: 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub' }
        : { state: 'ok', detail: '신뢰한 키와 같아요' }
    case 'auth':
      if (auth.kind === 'key-path' && auth.path === MISSING_KEY) {
        return { state: 'failed', reason: 'key-missing', detail: `키 파일이 없어요 · ${auth.path}`, todo: ['키 파일을 그 자리에 두거나 config의 IdentityFile을 고쳐 주세요'] }
      }
      return failure === 'auth' ? { state: 'failed', ...AUTH_FAILURE[auth.kind], ...(auth.kind === 'password' && { reason: 'password-rejected' as const }) } : { state: 'ok', detail: '로그인했어요' }
    case 'facts': {
      const { facts } = makeSnapshot(name, Date.now())
      const days = Math.round((Date.now() - facts.bootedAt!) / DAY)
      return { state: 'ok', detail: `${name} · ${facts.os} · ${facts.arch} · 업타임 ${days}일` }
    }
  }
}

/** 비밀번호 로그인과 이름에 locked가 든 키는 묻는다 */
const secretFor = ({ auth }: CheckDraft): 'password' | 'passphrase' | undefined =>
  auth.kind === 'password' ? 'password' : auth.kind === 'key-path' && auth.path.includes('locked') ? 'passphrase' : undefined

/** 묻던 단계를 다시 돌린다 */
function resume(checkId: string): void {
  const entry = state.checks.get(checkId)
  const step = entry?.check.steps.find((s) => s.state === 'needs-secret' || s.loginUrl)
  if (!entry || !step) return
  entry.answered = true
  step.state = 'waiting'
  delete step.secret
  delete step.loginUrl
  entry.check.result = 'running'
  advance(checkId)
}

/** 다음에 기다리는 단계 하나를 진행한다 */
function advance(checkId: string): void {
  const entry = state.checks.get(checkId)
  if (!entry) return
  const { check } = entry
  const step = check.steps.find((s) => s.state === 'waiting')
  if (!step) {
    check.result = 'ok'
    emit(check)
    const { savedId } = entry
    if (savedId) setStatus(savedId, { kind: 'connected', since: Date.now() })
    return
  }
  step.state = 'running'
  emit(check)
  entry.timer = window.setTimeout(() => {
    const secret = step.id === 'auth' && !entry.answered ? secretFor(check.draft) : undefined
    if (secret) {
      Object.assign(step, { state: 'needs-secret', secret, detail: secret === 'password' ? '서버의 비밀번호를 넣어 주세요' : '키 암호를 넣어 주세요' })
      check.result = 'needs-secret'
      return emit(check)
    }
    // 브라우저 로그인을 기다리는 모습. 버튼을 누르면 이어 간다
    if (step.id === 'auth' && !entry.answered && check.draft.user === 'login') {
      Object.assign(step, { detail: 'Tailscale SSH가 브라우저 로그인을 요청했어요', loginUrl: 'https://login.tailscale.com/a/practice' })
      return emit(check)
    }
    Object.assign(step, outcome(check, step.id))
    if (step.state === 'failed') {
      for (const rest of check.steps) if (rest.state === 'waiting') rest.state = 'skipped'
      check.result = 'failed'
      emit(check)
    } else if (step.state === 'needs-trust') {
      check.result = 'needs-trust'
      emit(check)
    } else {
      advance(checkId)
    }
  }, CHECK_STEP_MS)
}

/** 상태를 통째로 바꾸기 전에 부른다. 진행 중이던 확인은 취소로 끝내고 화면에 알린다 */
export function abortChecks(): void {
  for (const { check: current, timer } of state.checks.values()) {
    window.clearTimeout(timer)
    if (current.result !== 'running' && current.result !== 'needs-trust' && current.result !== 'needs-secret') continue
    for (const step of current.steps) {
      if (step.state === 'waiting' || step.state === 'running' || step.state === 'needs-trust' || step.state === 'needs-secret') {
        step.state = 'skipped'
        delete step.detail
      }
    }
    current.result = 'cancelled'
    emit(current)
  }
}

export const check: InfraDeskApi['check'] = {
  async startSaved(serverId) {
    const server = state.servers.find((s) => s.id === serverId)
    if (!server) return fail('not-found', '서버가 없어요')
    const started = await check.start(server)
    const entry = started.ok ? state.checks.get(started.value) : undefined
    if (entry) entry.savedId = serverId
    return started
  },

  async startEdit(serverId, draft) {
    if (!state.servers.some((s) => s.id === serverId)) return fail('not-found', '서버가 없어요')
    return check.start(draft)
  },

  // 적은 값은 보지 않는다. 저장한 서버의 바뀐 키를 신뢰하는 흐름은 아직 흉내 내지 않는다
  async answer(checkId) {
    resume(checkId)
  },
  async openLogin(checkId) {
    resume(checkId)
  },
  async trustChangedKey() {
    return fail('not-allowed', '이 키는 여기서 신뢰할 수 없어요')
  },

  async start(draft) {
    await delay()
    const { password: _password, ...rest } = draft // 비밀번호는 남기지 않는다
    const id = newId('check')
    state.checks.set(id, {
      check: { id, draft: rest, steps: ORDER.map((step) => ({ id: step, state: 'waiting' })), result: 'running' }
    })
    advance(id)
    return ok(id)
  },

  watch(checkId, cb): Unsubscribe {
    const set = watchers.get(checkId) ?? new Set()
    watchers.set(checkId, set)
    const subscriber = (c: ConnectionCheck): void => cb(c)
    set.add(subscriber)
    const current = state.checks.get(checkId)?.check
    if (current) subscriber(structuredClone(current))
    return () => set.delete(subscriber)
  },

  async trustHostKey(checkId) {
    await delay()
    const current = state.checks.get(checkId)?.check
    if (current?.result !== 'needs-trust') return
    const step = current.steps.find((s) => s.state === 'needs-trust')
    if (!step) return
    step.state = 'ok'
    step.detail = '신뢰했어요'
    current.result = 'running'
    state.trustedHosts.add(current.draft.host)
    advance(checkId)
  },

  async cancel(checkId) {
    window.clearTimeout(state.checks.get(checkId)?.timer)
    state.checks.delete(checkId)
    watchers.delete(checkId)
  }
}

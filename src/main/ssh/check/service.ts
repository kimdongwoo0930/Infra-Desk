// 진행 중인 연결 확인은 main이 갖는다. 화면은 확인 번호로만 부른다. Electron을 가져오지 않는다.
// 저장한 서버의 확인은 main이 가진 값만 쓰고, 지문과 비밀번호는 여기 기록에서 꺼내 저장한다
import { createHash, randomUUID } from 'node:crypto'
import type { Problem } from '../../../shared/models/app'
import type { ConnectionCheck } from '../../../shared/models/check'
import type { Result } from '../../../shared/models/result'
import type { HostKey, Server, ServerDraft } from '../../../shared/models/server'
import * as rules from '../../../shared/rules/serverRules'
import type { Passed, Pool } from '../pool/pool'
import { statusOf } from '../pool/status'
import { fail, type Failure } from '../../../shared/rules/serverRules'
import { loginUrlIn } from '../connection/banner'
import { draftOf, sameLogin } from './draft'
import { startCheck, type RunningCheck } from './runner'
import { createSignLine, userAsking, type SignLine } from '../connection/signLine'
import type { Recorder } from '../../log/record'
import type { Keepalive } from '../connection/client'
import { checkSteps, keepaliveOf, type CheckStepOptions, type Secrets } from './steps'
import type { DataService, Unlocked } from '../../store/dataService'
import { createOffered, type Offered } from '../../importFrom/offered'
import { addedKeepMs, checkKeepMs, checksMaxActive, checksMaxFinished } from '../../config/ssh'

export interface CheckDeps {
  data: DataService
  os: CheckStepOptions['os']
  home: () => string
  agentSocket: () => string | undefined
  log: Recorder
  /** 화면에 보여준 ssh config의 경로. 없으면 어떤 경로도 받지 않는다 */
  offered?: Offered
  /** agent의 서명 차례. 접속 풀과 같은 것을 준다 */
  signLine?: SignLine
  tailscaleOn?: CheckStepOptions['tailscaleOn']
  lookup?: CheckStepOptions['lookup']
  /** 테스트에서 바꾼다. 없으면 설정의 간격 */
  keepalive?: Keepalive
  openExternal: (url: string) => Promise<void>
  /** 그 창에만 보낸다 */
  send: (owner: number, check: ConnectionCheck) => void
  /** 서버의 상태와 연결을 두는 곳 */
  pool: Pool
  /** 지문을 저장해서 서버 목록이 바뀜 */
  dataChanged: () => void
  report: (problem: Problem) => void
  /** 진행 중(묻는 중 포함)인 확인의 수 */
  maxActive?: number
  /** 끝난 확인을 저장에 쓰려고 두는 시간 */
  keptMs?: number
  /** 추가 중에 통과한 연결을 두는 시간 */
  addedMs?: number
}

interface Entry {
  owner: number
  /** 한 서버에 하나씩 */
  slot: string
  /** 저장한 서버의 확인이면 시작할 때의 서버 */
  server?: Server
  /** 편집 중인 확인이면 시작할 때의 서버. 살아 있는 연결과 상태는 건드리지 않는다 */
  editing?: Server
  /** 편집 확인을 시작할 때 적은 비밀번호의 해시 */
  typed?: string
  draft: ConnectionCheck['draft']
  /** 추가 중에 적은 비밀번호. 로그인 단계가 끝나면 버린다 */
  password?: string
  /** 추가 중에 로그인에 쓴 비밀번호의 해시. 저장하는 것과 같은지만 본다 */
  used?: string
  /** 저장한 비밀번호를 쓰지 않고 묻는다 */
  askPassword?: boolean
  /** 추가 중에 물어서 받았고 저장하기로 한 비밀번호. 저장할 때 쓴다 */
  remembered?: string
  /** 키 경로로 온 서버를 확인하면서 물었고 로그인까지 된 키 암호. 저장할 때 그 키의 것이 된다 */
  unlocked?: Unlocked
  run: RunningCheck
  latest?: ConnectionCheck
  finished: boolean
  /** 버린 확인. 늦게 오는 알림은 상태를 바꾸지 않는다 */
  dead: boolean
  /** 추가 중에 통과한 연결. 저장할 때까지 잠깐 든다 */
  passed?: Passed & { timer: NodeJS.Timeout }
  timer?: NodeJS.Timeout
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex')

const NOT_OFFERED = (): Failure => fail('not-offered', 'ssh config를 다시 읽은 뒤에 골라 주세요')

const EXPIRED = (): Failure => fail('check-expired', '확인한 지 오래됐어요. 다시 확인해 주세요')

export function createCheckService(deps: CheckDeps) {
  const { data, pool, maxActive = checksMaxActive, keptMs = checkKeepMs, addedMs = addedKeepMs, offered = createOffered() } = deps
  const entries = new Map<string, Entry>()
  const signing = userAsking(deps.signLine ?? createSignLine())

  /** 화면에 알리기. 창이 닫히는 중이라 실패해도 정리와 다음 항목은 이어서 한다 */
  function notify(send: () => void): void {
    try {
      send()
    } catch (error) {
      console.error('화면에 알리지 못했어요', error)
    }
  }

  const mine = (owner: number, id: string): Entry | undefined => {
    const entry = entries.get(id)
    return entry?.owner === owner ? entry : undefined
  }

  /** 저장을 기다리며 들고 있던 연결을 꺼낸다. 꺼낸 쪽이 넘기거나 닫는다 */
  function takePassed(entry: Entry): Passed | undefined {
    const { passed } = entry
    entry.passed = undefined
    clearTimeout(passed?.timer)
    return passed
  }

  const closePassed = (entry: Entry): void => takePassed(entry)?.connection.close()

  /** 추가 중인 서버의 통과한 연결 */
  function keepPassed(entry: Entry, { connection, info, notes, signed }: Passed): boolean {
    if (!pool.enabled || entry.dead) return false
    closePassed(entry)
    const timer = setTimeout(() => closePassed(entry), addedMs)
    timer.unref()
    entry.passed = { connection, info, notes, signed, timer }
    connection.onClose(() => {
      if (entry.passed?.connection === connection) closePassed(entry)
    })
    return true
  }

  /** 확인을 끝내고 잊는다 */
  function drop(id: string, entry: Entry): void {
    const { server, finished, latest } = entry
    // 비밀값과 연결부터 정리하고, 상태는 마지막에 알린다
    entry.dead = true
    entry.password = entry.remembered = undefined
    entry.unlocked = undefined
    clearTimeout(entry.timer)
    entries.delete(id)
    entry.run.cancel()
    closePassed(entry)
    if (server && !finished) pool.checkCancelled(server.id, latest?.result === 'needs-trust' ? { kind: 'trust-needed' } : undefined)
  }

  const dropWhere = (match: (entry: Entry) => boolean): void => {
    for (const [id, entry] of [...entries]) if (match(entry)) drop(id, entry)
  }

  function onChange(id: string, entry: Entry, check: ConnectionCheck): void {
    if (!entry.dead) {
      entry.latest = check
      // 적은 비밀번호는 로그인 단계까지만. 지문을 묻고 이어 갈 때는 아직 그 앞이다
      if (check.steps.some((s) => s.id === 'auth' && (s.state === 'ok' || s.state === 'failed'))) entry.password = undefined
      const { server } = entry
      if (server) {
        // 지문이 통과한 때 바로 저장한다. 그 뒤 로그인이 실패해도
        if (check.hostKey && check.steps.some((s) => s.id === 'host-key' && s.state === 'ok')) pool.hostKeyPassed(server.id, check.hostKey, server)
      }
      const ended = check.result === 'ok' || check.result === 'failed'
      if (ended) finish(id, entry)
      if (server) {
        const status = statusOf(check, entry.run)
        if (ended) pool.checkFinished(server.id, status)
        else pool.checkProgress(server.id, status)
      }
    }
    notify(() => deps.send(entry.owner, withSameAsBefore(entry, withSameKey(entry, check))))
  }

  /** 다른 주소로 같은 서버를 또 추가하는 것일 수 있다. 알리기만 한다. 이름은 앱에 저장한 것 */
  function withSameKey({ server, editing }: Entry, check: ConnectionCheck): ConnectionCheck {
    const fingerprint = check.result === 'needs-trust' ? check.hostKey?.fingerprint : undefined
    if (!fingerprint) return check
    const self = (server ?? editing)?.id
    const names = data.servers.list().filter((s) => s.id !== self && s.hostKey?.fingerprint === fingerprint).map((s) => s.name)
    return names.length > 0 ? { ...check, sameKey: names } : check
  }

  /** 주소를 바꾼 서버면 이 서버에 전에 신뢰한 키와 같은지 알린다. 편집하는 중이거나, 확인 없이 저장한 뒤 */
  function withSameAsBefore({ server, editing, draft }: Entry, check: ConnectionCheck): ConnectionCheck {
    const known = editing ?? server
    // 저장한 지문이 있으면 편집에서 주소를 바꿨을 때만 비교한다
    const before = known?.hostKey ? (editing && !rules.sameAddress(editing, draft) ? known.hostKey : undefined) : known?.previousKey
    if (!before || !check.hostKey) return check
    return check.hostKey.fingerprint === before.fingerprint
      ? { ...check, sameAsBefore: true }
      : { ...check, sameAsBefore: false, previousKey: { type: before.type, fingerprint: before.fingerprint } }
  }

  function finish(id: string, entry: Entry): void {
    entry.finished = true
    entry.password = undefined
    // 통과가 아니면 물어서 받은 비밀번호도 바로 놓는다
    if (entry.latest?.result !== 'ok') {
      entry.remembered = undefined
      entry.unlocked = undefined
    }
    entry.timer = setTimeout(() => drop(id, entry), keptMs)
    entry.timer.unref()
    const done = [...entries].filter(([, e]) => e.finished)
    for (const [old, e] of done.slice(0, Math.max(0, done.length - checksMaxFinished))) drop(old, e)
  }

  const noEncryption = (what: string): void =>
    deps.report({ title: `${what} 저장하지 못했어요`, body: '로그인은 됐어요. 이 컴퓨터에서 암호화를 쓸 수 없거나 파일에 쓰지 못했어요' })

  function secretsFor(entry: () => Entry): Secrets {
    return {
      // 저장한 비밀번호는 저장한 서버의 확인에서만. 주소와 사용자는 main의 것이다
      password: async () => {
        const current = entry()
        const { server, editing, password, askPassword, draft } = current
        if (askPassword) return undefined
        if (server) return data.secrets.serverPassword(server.id, server)
        // 편집 중이면 적은 것이 없을 때만 저장한 것. 고친 주소·사용자가 저장한 것과 다르면 저장소가 주지 않는다
        const value = password ?? (editing ? await data.secrets.serverPassword(editing.id, draft) : undefined)
        if (value) current.used = digest(value)
        return value
      },
      // 키 경로로 온 서버라도 그 파일이 키 목록에 있으면 그 키의 암호를 쓴다
      passphrase: async ({ keyId, path }) => {
        const id = keyId ?? data.servers.keyIdAt(path)
        return id ? data.secrets.passphrase(id) : undefined
      },
      async accepted(answer) {
        const current = entry()
        const { auth } = current.draft
        if (answer.secret === 'passphrase') {
          const keyId = auth.kind === 'key' ? auth.keyId : auth.kind === 'key-path' ? data.servers.keyIdAt(auth.path) : undefined
          if (!keyId) {
            if (auth.kind !== 'key-path') return
            const remember = answer.remember && (await data.secrets.available())
            if (answer.remember && !remember) noEncryption('키 암호를')
            current.unlocked = { value: answer.value, remember }
            return
          }
          const result = await data.secrets.rememberPassphrase(keyId, answer.value, answer.remember)
          if (!result.ok) noEncryption('키 암호를')
          pool.passphraseReady(keyId)
          return
        }
        if (!current.server) current.used = digest(answer.value)
        if (answer.remember) {
          if (current.server) {
            const result = await data.secrets.rememberPassword(current.server.id, answer.value, current.server)
            if (result.ok) deps.dataChanged()
            else noEncryption('비밀번호를')
          } else if (await data.secrets.available()) {
            current.remembered = answer.value
          } else noEncryption('비밀번호를')
        }
      }
    }
  }

  /**
   * 키 암호를 새로 알았으면(서버를 저장함) 같은 키의 암호를 묻고 있던 확인을 이어 간다.
   * 새 확인을 만들지 않고 답해서, 앞에서 신뢰한 지문을 다시 묻지 않는다
   */
  async function resumeKey(owner: number, keyId: string): Promise<void> {
    const value = await data.secrets.passphrase(keyId)
    if (value === undefined) return
    for (const entry of entries.values()) {
      if (entry.owner !== owner || entry.finished || entry.latest?.result !== 'needs-secret') continue
      if (!entry.latest.steps.some((s) => s.state === 'needs-secret' && s.secret === 'passphrase')) continue
      const { auth } = entry.draft
      const uses = auth.kind === 'key' ? auth.keyId : auth.kind === 'key-path' ? data.servers.keyIdAt(auth.path) : undefined
      if (uses === keyId) void entry.run.answer(value, false)
    }
  }

  const saved = (owner: number, { auth }: Server): void => {
    if (auth.kind === 'key') void resumeKey(owner, auth.keyId).catch(() => {})
  }

  interface Begin {
    owner: number
    draft: ConnectionCheck['draft']
    server?: Server
    editing?: Server
    password?: string
    replacing?: HostKey
    askPassword?: boolean
  }

  function begin({ owner, draft, server, editing, password, replacing, askPassword }: Begin): Result<string> {
    const slot = server ? `server ${server.id}` : editing ? `edit ${editing.id}` : `draft ${draft.host.toLowerCase()} ${draft.port} ${draft.user}`
    // 같은 서버의 확인을 바꿔 넣는다. 상태는 처음 시작하기 전의 것으로 되돌아간다
    dropWhere((e) => e.slot === slot)
    if ([...entries.values()].filter((e) => !e.finished).length >= maxActive) {
      return fail('too-many-checks', '확인 중인 서버가 너무 많아요. 끝난 뒤에 다시 해 주세요')
    }
    const id = randomUUID()
    const entry: Entry = {
      owner,
      slot,
      server,
      editing,
      typed: password === undefined ? undefined : digest(password),
      draft,
      password,
      askPassword,
      finished: false,
      dead: false,
      run: undefined as unknown as RunningCheck
    }
    entries.set(id, entry)
    const steps = checkSteps({
      os: deps.os,
      home: deps.home,
      agentSocket: deps.agentSocket,
      log: deps.log,
      tailscaleOn: deps.tailscaleOn,
      agentAsking: signing,
      lookup: deps.lookup,
      keepalive: deps.keepalive ?? keepaliveOf(data.settings.get().servers.keepaliveSec),
      key: (keyId) => data.keys.list().find((k) => k.id === keyId),
      secrets: secretsFor(() => entry)
    })
    entry.run = startCheck({
      id,
      draft,
      steps,
      replacing,
      adding: !server,
      serverId: (server ?? editing)?.id,
      handOver: (connection, info, notes, signed) =>
        server ? !entry.dead && pool.adopt(server.id, { connection, info, notes, signed }) : keepPassed(entry, { connection, info, notes, signed }),
      timeoutSec: data.settings.get().servers.checkTimeoutSec,
      // 저장한 서버에 지문이 없으면 같은 주소·포트로 저장한 다른 서버들의 것과 비교한다
      // 편집에서는 주소와 포트가 그대로일 때만 이 서버의 지문을 본다
      trusted: () => {
        const own = server ?? (editing && rules.sameAddress(editing, draft) ? editing : undefined)
        return (own && data.servers.get(own.id)?.hostKey) || data.servers.trustedKeysAt(draft.host, draft.port)
      },
      onChange: (check) => onChange(id, entry, check)
    })
    if (server) pool.checkStarted(server.id)
    return { ok: true, value: id }
  }

  return {
    /** 추가 중인 서버 */
    start(owner: number, { password, ...draft }: ServerDraft): Result<string> {
      const { auth } = draft
      // 화면이 보낸 경로는 방금 ssh config에서 읽어 보여준 것만
      if (!offered.allows(owner, auth)) return NOT_OFFERED()
      const invalid = rules.checkTarget(draft)
      if (invalid) return invalid
      if (auth.kind === 'key' && !data.keys.list().some((k) => k.id === auth.keyId)) return fail('invalid-key', '키를 골라주세요')
      return begin({ owner, draft, password: password || undefined })
    },

    /** askPassword면 저장한 비밀번호를 쓰지 않고 묻는다. 로그인에 성공하면 새 것으로 바꿔 저장한다 */
    startSaved(owner: number, serverId: string, askPassword = false): Result<string> {
      const server = data.servers.get(serverId)
      return server ? begin({ owner, draft: draftOf(server), server, askPassword }) : fail('not-found', '서버가 없어요')
    },

    /** 저장한 서버를 편집하는 중의 확인. 저장하기 전에는 지금의 연결과 상태를 그대로 둔다 */
    startEdit(owner: number, serverId: string, { password, ...draft }: ServerDraft): Result<string> {
      const current = data.servers.get(serverId)
      if (!current) return fail('not-found', '서버가 없어요')
      const invalid = data.servers.checkEdit(current, draft)
      if (invalid) return invalid
      return begin({ owner, draft: { ...draft, source: current.source }, editing: current, password: password || undefined })
    },

    /** 편집한 값을 저장한다. checkId가 있으면 그 편집 확인의 지문과 상태, 연결을 붙인다 */
    async update(owner: number, serverId: string, draft: ServerDraft, checkId?: string): Promise<Result<Server>> {
      const current = data.servers.get(serverId)
      if (!current) return fail('not-found', '서버가 없어요')
      const entry = checkId === undefined ? undefined : mine(owner, checkId)
      if (checkId !== undefined && entry?.editing?.id !== serverId) return EXPIRED()
      const passwordAuth = draft.auth.kind === 'password'
      // 확인한 뒤에 비밀번호를 고쳤으면 그 연결도 결과도 쓰지 않는다
      const typed = draft.password ? digest(draft.password) : undefined
      const retyped = passwordAuth && (typed !== entry?.typed || (typed !== undefined && entry?.used !== undefined && typed !== entry.used))
      const same = entry !== undefined && sameLogin(entry.draft, draft) && !retyped
      const password = draft.password ?? (same && passwordAuth ? entry.remembered : undefined)
      // 접속 정보를 건드리거나 지금 값의 확인 결과를 받는지. 아니면(이름과 그룹만) 연결을 끊지 않는다
      const touch = same || (passwordAuth && password !== undefined) || !sameLogin(current, draft)
      const blocked = [...entries.values()].some(
        (e) => e.owner === owner && e.editing?.id === serverId && e.run.blocked() && rules.sameAddress(e.draft, draft)
      )
      if (touch && blocked) return fail('host-key-changed', '전에 신뢰한 키와 달라서 저장하지 않았어요')

      const latest = entry?.latest
      const passed = latest?.steps.some((s) => s.id === 'host-key' && s.state === 'ok')
      const hostKey =
        entry && rules.sameAddress(entry.draft, draft) && passed && latest?.hostKey ? { ...latest.hostKey, trustedAt: Date.now() } : undefined
      const status = same && latest && latest.result !== 'running' && latest.result !== 'needs-secret' ? statusOf(latest, entry.run) : undefined
      const kept = entry && takePassed(entry)
      let handed = false
      try {
        const result = await data.servers.update(serverId, { ...draft, ...(password !== undefined && { password }) }, hostKey)
        if (!result.ok || !touch) return result
        // 옛 값으로 돌던 확인과 편집 확인은 그만둔다
        dropWhere((e) => (e.server ?? e.editing)?.id === serverId)
        const fits = same && hostKey !== undefined && result.value.hostKey?.fingerprint === hostKey.fingerprint
        handed = fits
        pool.edited(serverId, status, fits ? kept : undefined)
        saved(owner, result.value)
        return result
      } finally {
        if (!handed) kept?.connection.close()
      }
    },

    trust(owner: number, id: string): void {
      void mine(owner, id)?.run.trust()
    },

    answer(owner: number, id: string, value: string, remember: boolean): void {
      void mine(owner, id)?.run.answer(value, remember)
    },

    /** 화면이 보낸 주소는 받지 않는다. 확인에 실린 주소를 다시 보고 연다 */
    async openLogin(owner: number, id: string): Promise<void> {
      const entry = mine(owner, id)
      if (!entry || entry.finished) return
      const url = entry.latest?.steps.find((s) => s.state === 'running')?.loginUrl
      if (url && loginUrlIn(url) === url) await deps.openExternal(url)
    },

    /** 저장한 서버의 지문이 바뀌어 막힌 뒤, 보여준 새 지문만 신뢰하고 다시 확인한다 */
    trustChangedKey(owner: number, id: string, fingerprint: string): Result<string> {
      const entry = mine(owner, id)
      if (!entry) return EXPIRED()
      const reason = entry.run.blocked()
      const received = entry.latest?.steps.find((s) => s.changedKey)?.changedKey?.received
      if (!entry.server || !entry.finished || (reason !== 'changed-app' && reason !== 'changed-known') || received?.fingerprint !== fingerprint) {
        return fail('not-allowed', '이 키는 여기서 신뢰할 수 없어요')
      }
      const server = data.servers.get(entry.server.id)
      if (!server) return fail('not-found', '서버가 없어요')
      return begin({ owner, draft: draftOf(server), server, replacing: received, askPassword: entry.askPassword })
    },

    cancel(owner: number, id: string): void {
      const entry = mine(owner, id)
      if (entry) drop(id, entry)
    },

    /** 저장한 비밀값을 모두 지울 때. 저장을 기다리며 들고 있던 비밀번호도 놓는다 */
    forgetRemembered(): void {
      for (const entry of entries.values()) {
        entry.remembered = undefined
        entry.unlocked = undefined
      }
    },

    /** 창을 닫거나 새로 고침 */
    cancelOwner(owner: number): void {
      offered.forget(owner)
      dropWhere((e) => e.owner === owner)
    },
    cancelAll(): void {
      offered.clear()
      dropWhere(() => true)
    },

    /** 서버 목록이 바뀐 뒤에 부른다. 지워지거나 접속 정보가 바뀐 서버의 확인은 그만둔다 */
    serversChanged(): void {
      const servers = new Map(data.servers.list().map((s) => [s.id, s]))
      dropWhere((e) => {
        if (e.editing) return !servers.has(e.editing.id)
        if (!e.server) return false
        const now = servers.get(e.server.id)
        return !now || !sameLogin(e.draft, draftOf(now))
      })
      pool.serversChanged()
    },

    /** checkId가 있으면 main의 기록으로 지문과 상태, 연결을 붙인다 */
    async save(owner: number, draft: ServerDraft, checkId?: string): Promise<Result<Server>> {
      if (!offered.allows(owner, draft.auth)) return NOT_OFFERED()
      if (checkId === undefined) {
        const result = await data.servers.save(draft)
        if (result.ok) {
          pool.saved(result.value.id, undefined)
          saved(owner, result.value)
        }
        return result
      }
      const entry = mine(owner, checkId)
      // 저장한 서버의 확인으로 새 서버를 만들지 않는다
      if (!entry || entry.server || entry.editing) return EXPIRED()
      const sameAddress = rules.sameAddress(entry.draft, draft)
      if (sameAddress && entry.run.blocked()) return fail('host-key-changed', '전에 신뢰한 키와 달라서 저장하지 않았어요')
      const { latest } = entry
      const passed = latest?.steps.some((s) => s.id === 'host-key' && s.state === 'ok')
      const hostKey = sameAddress && passed && latest?.hostKey ? { ...latest.hostKey, trustedAt: Date.now() } : undefined
      // 확인한 것과 다른 비밀번호를 저장하면 그 연결도 결과도 그 비밀번호의 것이 아니다
      const retyped = draft.password !== undefined && entry.used !== undefined && digest(draft.password) !== entry.used
      const same = sameLogin(entry.draft, draft) && !retyped
      const password =
        draft.password ?? (same && draft.auth.kind === 'password' ? entry.remembered : undefined)
      // 저장하면 확인은 그만둔다. 진행 중의 상태는 옮기지 않는다
      const status = same && latest && latest.result !== 'running' && latest.result !== 'needs-secret' ? statusOf(latest, entry.run) : undefined
      // 키 암호는 주소를 고쳤어도 같은 파일의 것이다
      const unlocked = draft.auth.kind === 'key-path' && entry.draft.auth.kind === 'key-path' && draft.auth.path === entry.draft.auth.path ? entry.unlocked : undefined
      // 저장하는 사이에 시간이 지나거나 창이 닫혀도 이 연결은 여기서 정한다
      const kept = takePassed(entry)
      let handed = false
      try {
        const result = await data.servers.save({ ...draft, ...(password !== undefined && { password }) }, hostKey, unlocked)
        if (result.ok) {
          if (unlocked && result.value.auth.kind === 'key') pool.passphraseReady(result.value.auth.keyId)
          drop(checkId, entry)
          // 확인한 것과 로그인에 쓰는 것과 지문이 같은 서버에만 붙인다
          const fits = same && hostKey !== undefined && result.value.hostKey?.fingerprint === hostKey.fingerprint
          handed = fits
          pool.saved(result.value.id, status, fits ? kept : undefined)
          saved(owner, result.value)
        }
        return result
      } finally {
        if (!handed) kept?.connection.close()
      }
    }
  }
}

export type CheckService = ReturnType<typeof createCheckService>

// 진짜로 확인하는 단계. 지금은 주소 찾기, 포트 연결, 지문 확인, 로그인, 서버 정보
import { expandPath } from '../../system/paths'
import { lockCommand } from '../../keys/keyCommands'
import { osTextFor } from '../../../shared/config/os'
import { join } from 'node:path'
import type { Os } from '../../../shared/config/os'
import type { BlockReason, CheckStep, ConnectionCheck } from '../../../shared/models/check'
import { isTailscaleName } from '../../../shared/rules/serverRules'
import { shown } from '../../../shared/rules/text'
import { loadKey, type Convertible } from '../../keys/inspectKey'
import { rewriteTodo } from '../../keys/keyCommands'
import type { LoginAgent, SignAsking } from '../connection/agent'
import { prepareAgent } from './agentLogin'
import { readBanner } from '../connection/banner'
import { openVerified, type Keepalive, type VerifiedConnection } from '../connection/client'
import { connectPort, type Dial } from '../connection/connect'
import { runCommand } from '../../commands/run'
import type { Recorder } from '../../log/record'
import { describeFacts, FACTS_COMMAND, parseFacts } from '../../commands/facts'
import { algorithmsFor, describeHostKey, keyNameOfLabel, type ServerKey } from '../trust/hostKey'
import { judge, type Judgment } from '../trust/judge'
import { knownHostName, readKnownHosts } from '../trust/knownHosts'
import type { Credential, LoginResult, ProvideMethod } from '../connection/login'
import { resolveHost, type Lookup } from '../connection/lookup'
import {
  AGENT_FAILURE,
  customAgentFailure,
  BLOCKED,
  forgetKnownKey,
  seeSavedServers,
  brokenElsewhere,
  differsFrom,
  CHANGED_DURING_FACTS,
  CHANGED_DURING_LOGIN,
  FACTS_UNREAD,
  TAILSCALE_OFF,
  handshakeFailure,
  HOST_KEY_ASK,
  HOST_KEY_ASK_OTHER_TYPE,
  HOST_KEY_PASSED,
  INVALID_HOST,
  KEY_CHANGED,
  LOGGED_IN,
  NOT_CHECKED,
  LOGIN_IN_BROWSER,
  loginFailure,
  tailscaleRefused,
  checkUser,
  portFailure,
  SECRET_ASK,
  SECRET_WRONG,
  STORED_PASSPHRASE_WRONG,
  UNKNOWN_KEY,
  UNKNOWN_LOGIN_LINK,
  type PortTarget
} from './reasons'
import type { Answer, Step, StepContext, StepResult, Steps } from './runner'
import { secondMs } from '../../../shared/config/time'
import { bannersMaxPerCheck, keepaliveCountMax } from '../../config/ssh'
import { DEFAULT_SETTINGS } from '../../../shared/config/settings'

type Draft = ConnectionCheck['draft']

export interface Secrets {
  /** 방금 적었거나 저장해 둔 것. 없으면 묻는다 */
  password(draft: Draft): Promise<string | undefined>
  /** 이번 실행에 기억했거나 저장한 키 암호 */
  passphrase(key: { keyId?: string; path: string }): Promise<string | undefined>
  /** 물어서 받은 값으로 로그인이 됐을 때. remember면 저장(조각 5), 아니면 앱이 켜진 동안만 */
  accepted?(answer: Answer, draft: Draft): void | Promise<void>
}

export interface CheckStepOptions {
  os: PortTarget['os']
  /** 홈 폴더. 앱에서는 system/env.ts의 homeDir (테스트 홈을 따른다) */
  home: () => string
  /** 로그인 정보. 서버가 그 방식을 받겠다고 한 뒤에만 부른다 */
  secrets: Secrets
  /** 키 목록의 키. 없는 id면 undefined */
  key: (keyId: string) => { path: string; fingerprint: string } | undefined
  /** 앱에서는 agent.ts의 defaultAgentSocket */
  agentSocket: () => string | undefined
  /** 테스트에서 바꿔 끼운다 */
  lookup?: Lookup
  dial?: Dial
  staggerMs?: number
  keepalive?: Keepalive
  /** 서버에서 실행한 명령을 적는 곳 */
  log: Recorder
  /** 이 컴퓨터의 Tailscale이 켜져 있는지. 없으면 보지 않는다 */
  tailscaleOn?: () => boolean
  /** agent에 서명을 부탁하기 전에 차례를 묻는다. 저절로 하는 연결은 횟수도 센다 */
  agentAsking?: SignAsking
}

const dnsStep =
  ({ lookup, tailscaleOn }: CheckStepOptions): Step =>
  async ({ draft, seconds, signal, found }) => {
    if (draft.user.startsWith('-')) return { state: 'failed', detail: INVALID_HOST.detail, hints: INVALID_HOST.hints, todo: INVALID_HOST.todo }
    // 꺼진 Tailscale의 주소는 기다려 봐야 닿지 않는다
    if (tailscaleOn && isTailscaleName(draft.host) && !tailscaleOn()) return { state: 'failed', reason: 'tailscale-off', ...TAILSCALE_OFF, down: 'dns' }
    const result = await resolveHost(draft.host, { signal, seconds, lookup })
    if (!result.ok) return { state: 'failed', detail: result.detail, hints: result.hints, todo: result.todo, down: 'dns' }
    found.addresses = result.addresses
    return { state: 'ok', detail: result.detail }
  }

/** 주소 찾기가 돌려준 주소로 연결한다. 실패하면 화면에 보일 결과 */
async function openPort(
  { os, dial, staggerMs }: CheckStepOptions,
  { draft: { host, port }, seconds, signal, found, keep }: StepContext
): Promise<StepResult> {
  const result = await connectPort(found.addresses, port, { signal, dial, staggerMs })
  if (!result.ok) {
    const { detail, hints, todo } = portFailure(result.code, { host, address: result.address, port, seconds, os })
    return { state: 'failed', detail, hints, ...(todo && { todo }), down: result.code === 'timeout' ? 'timeout' : 'refused' }
  }
  const { connection } = result
  keep(connection.close)
  found.connection = connection
  return { state: 'ok', detail: `${port}번 포트 열림 · ${connection.ms}ms` }
}

const portStep =
  (options: CheckStepOptions): Step =>
  (context) =>
    openPort(options, context)

/**
 * known_hosts에서 이 주소의 줄을 지우는 명령. 앱이 읽는 파일은 ~/.ssh/known_hosts 하나고 ssh-keygen -R도 거기를 고친다.
 * 셸에 붙여 넣는 글이라 주소에 쓰는 글자만 있을 때 만든다
 */
export function forgetCommand(host: string, port: number, os: Os): string | undefined {
  if (!/^[A-Za-z0-9._:%[\]-]+$/.test(host)) return undefined
  const name = knownHostName(host, port)
  // cmd.exe는 작은따옴표를 글자로 본다
  const quote = os === 'windows' ? '"' : "'"
  return `ssh-keygen -R ${name.startsWith('[') ? `${quote}${name}${quote}` : name}`
}

/** 서버 추가에서 막혔을 때 나갈 길 */
function addingTodo(reason: BlockReason, os: Os, { draft, adding }: StepContext, servers?: string[]): { todo?: string[]; command?: string } {
  if (!adding) return {}
  if (reason === 'changed-app' && servers) return { todo: [seeSavedServers(servers)] }
  if (reason !== 'changed-known') return {}
  const command = forgetCommand(draft.host, draft.port, os)
  return { todo: [forgetKnownKey(command)], ...(command && { command }) }
}

/**
 * 지문을 통과한 SSH 연결을 만든다. 소켓이 없으면 포트부터 다시 연결한다.
 * confirmed가 있으면 그 지문일 때만 통과한다
 */
async function connectVerified(
  options: CheckStepOptions,
  context: StepContext,
  confirmed: StepContext['confirmed']
): Promise<StepResult> {
  const { draft, seconds, signal, found, keep, trusted, replacing } = context
  // 판정이 보는 것과 같은 근거의 종류를 먼저 달라고 한다. 아니면 멀쩡한 서버가 바뀐 것으로 보인다
  const expected = [replacing ?? trusted ?? []].flat()
  const path = join(options.home(), '.ssh', 'known_hosts')
  const known = await readKnownHosts(path, draft.host, draft.port, signal)
  if (!found.connection) {
    const opened = await openPort(options, context)
    if (opened.state !== 'ok') return opened
  }
  const socket = found.connection!.release()
  found.released = found.connection
  delete found.connection
  if (socket.destroyed) return { state: 'failed', ...handshakeFailure('closed', seconds), down: 'refused' }

  let seen: { key: ServerKey; judgment: Judgment } | undefined
  const result = await openVerified({
    socket,
    keepalive: options.keepalive ?? keepaliveOf(DEFAULT_SETTINGS.servers.keepaliveSec),
    username: draft.user,
    signal,
    algorithms: algorithmsFor(expected.length > 0 ? [...new Set(expected.map((k) => keyNameOfLabel(k.type)))] : known.filter((e) => !e.revoked).map((e) => e.name)),
    hostVerifier: (blob) => {
      const key = describeHostKey(blob)
      if (!key) return false
      seen = { key, judgment: judge(key, { trusted, known, confirmed, replacing }) }
      // 물어볼 키도 서명까지 받아 본다. 공개 키는 누구나 받아 갈 수 있다. 로그인은 부르지 않으면 시작되지 않는다
      return seen.judgment.action !== 'block'
    }
  })
  if (result.ok) keep(result.connection.close)

  const judgment = seen?.judgment
  const hostKey = seen && { type: seen.key.type, fingerprint: seen.key.fingerprint }
  if (judgment?.action === 'block') {
    const { reason, trusted: before, servers, broken } = judgment
    // 추가와 편집에는 [바뀐 키 보기]가 없다. 그 서버의 개요와 같은 까닭을 말한다
    if (broken && servers && context.adding) return { state: 'failed', blocked: 'stored-broken', ...brokenElsewhere(servers) }
    return {
      state: 'failed',
      blocked: reason,
      ...BLOCKED[reason],
      ...(servers && { detail: differsFrom(servers) }),
      ...addingTodo(reason, options.os, context, servers),
      ...(before && { changedKey: { trusted: before, received: hostKey!, ...(servers && { servers }) } })
    }
  }
  if (!result.ok) {
    const down = result.code === 'silent' || result.code === 'stalled' ? 'timeout' : 'refused'
    return { state: 'failed', ...handshakeFailure(result.code, seconds), down }
  }
  if (!judgment) return { state: 'failed', ...handshakeFailure('unknown', seconds) }
  if (judgment.action === 'ask') {
    // 키의 주인인 것까지 봤다. 사용자가 답할 때까지 연결을 두지 않는다
    result.connection.close()
    const detail = judgment.otherTypeKnown ? HOST_KEY_ASK_OTHER_TYPE : HOST_KEY_ASK
    return { state: 'needs-trust', detail, hostKey: hostKey! }
  }
  found.ssh = result.connection
  return { state: 'ok', detail: HOST_KEY_PASSED[judgment.source], hostKey, source: judgment.source }
}

const hostKeyStep =
  (options: CheckStepOptions): Step =>
  (context) =>
    connectVerified(options, context, context.confirmed)

/** 서버가 그 방식을 받겠다고 한 뒤에 로그인 정보를 준비한다. 못 하면 stop에 화면에 보일 결과를 둔다 */
function credentials(options: CheckStepOptions, context: StepContext) {
  const { draft, signal, answer } = context
  const { auth } = draft
  const state: { stop?: StepResult; agent?: LoginAgent; keyChanged: boolean; used?: Answer; sent: boolean; reading: boolean; openKey?: CheckStep['openKey'] } = { keyChanged: false, sent: false, reading: false }
  const give = (stop: StepResult): undefined => void (state.stop = stop)
  const fail = (text: { detail: string; hints: string[]; todo?: string[]; fix?: CheckStep['fix']; reason?: CheckStep['reason'] }): undefined =>
    give({ state: 'failed', ...text })
  const ask = (
    secret: Answer['secret'],
    detail = SECRET_ASK[secret],
    verify?: (value: string, signal: AbortSignal) => Promise<boolean>
  ): undefined =>
    give({
      state: 'needs-secret',
      secret,
      detail,
      verify,
      wrong: SECRET_WRONG[secret],
      ...(detail !== SECRET_ASK[secret] && { retry: true })
    })

  /** 저장한 비밀값을 읽는다. 답이 오지 않은 채 시간이 지난 것은 서버의 탓이 아니라서 따로 적어 둔다 */
  async function read<T>(from: Promise<T>): Promise<T> {
    state.reading = true
    const value = await from
    state.reading = false
    return value
  }

  async function password(): Promise<Credential | undefined> {
    const typed = answer?.secret === 'password' ? answer : undefined
    const value = typed?.value ?? (await read(options.secrets.password(draft)))
    if (!value) return ask('password')
    state.used = typed
    return { type: 'password', password: value }
  }

  async function agent({ identityAgent, publicKey }: { identityAgent?: string; publicKey?: string }): Promise<Credential | undefined> {
    const { agentAsking } = options
    const prepared = await prepareAgent({
      os: options.os,
      home: options.home(),
      identityAgent,
      publicKey,
      defaultSocket: options.agentSocket,
      signal,
      keep: context.keep,
      // 차례를 기다리는 동안은 이 단계의 시간을 세지 않는다
      asking:
        agentAsking &&
        ((socket) => {
          const resume = context.hold()
          return agentAsking(socket).finally(resume)
        })
    })
    if ('failure' in prepared) return fail(prepared.failure)
    state.agent = prepared.agent
    return { type: 'agent', agent: prepared.agent }
  }

  async function keyFile(path: string, keyId: string | undefined, remembered: string | undefined): Promise<Credential | undefined> {
    const home = options.home()
    const typed = answer?.secret === 'passphrase' ? answer : undefined
    /** 물은 암호는 한 번만 풀어 본다. 푼 결과는 로그인할 때 그대로 쓴다 */
    const verify = async (value: string, within: AbortSignal): Promise<boolean> => {
      const result = await loadKey(path, home, value, within)
      if (!result.ok && result.code === 'wrong-passphrase') return false
      context.found.unlocked = result
      return true
    }
    let loaded = typed && context.found.unlocked
    delete context.found.unlocked
    if (!loaded) {
      loaded = await loadKey(path, home, undefined, signal)
      if (!loaded.ok && loaded.code === 'passphrase-required') {
        const stored = await read(options.secrets.passphrase({ keyId, path }))
        if (!stored) return ask('passphrase', SECRET_ASK.passphrase, verify)
        loaded = await loadKey(path, home, stored, signal)
        if (!loaded.ok && loaded.code === 'wrong-passphrase') return ask('passphrase', STORED_PASSPHRASE_WRONG, verify)
      }
    }
    if (loaded.ok) state.used = typed
    if (!loaded.ok) {
      const missing = loaded.code === 'not-found'
      // config에서 온 경로는 키 목록에 없다
      const fromConfig = auth.kind === 'key-path'
      if ('short' in loaded) {
        const { short, command } = loaded as Convertible
        return give({ state: 'failed', detail: `${short} · ${shown(path)}`, hints: [], todo: [rewriteTodo(command)], ...(command && { command }) })
      }
      return give({
        state: 'failed',
        detail: `${loaded.message} · ${shown(path)}`,
        hints: [],
        ...(missing && {
          todo: [fromConfig ? '키 파일을 그 자리에 두거나 config의 IdentityFile을 고쳐 주세요' : '파일을 옮겼다면 키 목록에서 다시 골라 주세요']
        }),
        ...(missing && { reason: 'key-missing' as const })
      })
    }
    const command = loaded.value.tooOpen ? lockCommand(expandPath(path.trim(), home)!) : undefined
    state.openKey = loaded.value.tooOpen ? (command ? { command } : {}) : false
    state.keyChanged = Boolean(remembered) && remembered !== loaded.value.fingerprint
    return { type: 'publickey', key: loaded.value.key }
  }

  /** 서버에 보낼 로그인 정보를 내줬는지 적어 둔다. 내준 뒤의 실패는 저절로 되풀이하지 않는다 */
  async function provide(method: ProvideMethod): Promise<Credential | undefined> {
    const credential = await prepare(method)
    state.sent ||= credential !== undefined
    return credential
  }

  async function prepare(method: ProvideMethod): Promise<Credential | undefined> {
    if (method === 'password') return password()
    if (auth.kind === 'agent') return agent(auth)
    if (auth.kind === 'key-path') return keyFile(auth.path, undefined, undefined)
    if (auth.kind !== 'key') return undefined
    const known = options.key(auth.keyId)
    return known ? keyFile(known.path, auth.keyId, known.fingerprint) : fail(UNKNOWN_KEY)
  }

  return { state, provide }
}

/** 받는 쪽이 Tailscale인지. 브라우저 확인 주소는 여기서만 받는다 */
const viaTailscale = ({ draft, found }: StepContext): boolean =>
  draft.auth.kind === 'tailscale-ssh' || isTailscaleName(draft.host) || found.addresses.some((a) => isTailscaleName(a.address))

/** 키 파일을 읽었으면 그때 본 권한을 결과에 싣는다. 통과하지 못하고 저장해도 알 수 있게 */
const authStep =
  (options: CheckStepOptions): Step =>
  async (context) => {
    const seen: { openKey?: CheckStep['openKey'] } = {}
    const result = await loginStep(options, context, seen)
    return (result.state === 'ok' || result.state === 'failed') && seen.openKey !== undefined ? { ...result, openKey: seen.openKey } : result
  }

async function loginStep(options: CheckStepOptions, context: StepContext, seen: { openKey?: CheckStep['openKey'] }): Promise<StepResult> {
  const { draft, seconds, signal, found } = context
  const { kind } = draft.auth
  // 묻느라 끊었으면 다시 연결하고, 앞에서 통과한 지문과 같은지 본 뒤에 로그인한다
  if (!found.ssh) {
    const again = await connectVerified(options, context, context.hostKey)
    if (again.state !== 'ok') return again
  }
  const ssh: VerifiedConnection = found.ssh!
  const { state, provide } = credentials(options, context)
  let result: LoginResult
  let banners = 0
  let told = false
  let unknownLink = false
  let bannered = false
  try {
    result = await ssh.login({
      want: kind === 'password' ? 'password' : kind === 'tailscale-ssh' ? 'none' : 'publickey',
      provide,
      signal,
      // 서버가 마음껏 보낼 수 있다. 앞의 몇 개만 보고, 화면에는 처음 주소 하나를 한 번만 알린다
      onBanner: (text) => {
        bannered = true
        if (told || ++banners > bannersMaxPerCheck || !viaTailscale(context)) return
        const { link, url } = readBanner(text)
        if (url) {
          told = true
          context.wait({ detail: LOGIN_IN_BROWSER, loginUrl: url })
        } else if (link) unknownLink = true
      }
    })
  } finally {
    state.agent?.close()
    seen.openKey = state.openKey
  }
  if (state.stop) return state.stop
  if (!result.ok && state.reading && result.code !== 'cancelled') {
    const { secretsSilent, secretsSilentHint } = osTextFor(options.os)
    return { state: 'failed', reason: 'keychain-silent', detail: secretsSilent, hints: [secretsSilentHint] }
  }
  const changed = state.keyChanged ? ` · ${KEY_CHANGED}` : ''
  if (result.ok) {
    found.signed = result.method !== 'none' && state.agent?.approved === true
    if (state.used) {
      try {
        await options.secrets.accepted?.(state.used, draft)
      } catch {
        // 기억하지 못해도 로그인은 됐다
      }
    }
    const how = result.method !== 'none' ? LOGGED_IN.plain : kind === 'tailscale-ssh' ? LOGGED_IN.tailscale : LOGGED_IN.nothing
    const notes = [
      ...(how === LOGGED_IN.nothing ? [NOT_CHECKED[kind === 'password' ? 'password' : 'key']] : []),
      ...(state.keyChanged ? [KEY_CHANGED] : [])
    ]
    return { state: 'ok', detail: `${how}${changed}`, ...(notes.length > 0 && { notes }) }
  }
  if (result.code === 'host-key-changed') {
    return { state: 'failed', blocked: 'changed-while-trusting', ...BLOCKED['changed-while-trusting'], detail: CHANGED_DURING_LOGIN }
  }
  if (unknownLink && !told) return { state: 'failed', ...UNKNOWN_LOGIN_LINK }
  // 확인 주소를 내놓고 기다리던 것은 거절이 아니다
  if (result.code === 'closed' && result.endedFirst && bannered && !told && viaTailscale(context)) {
    return { state: 'failed', ...tailscaleRefused(draft.user), fix: 'user' }
  }
  const methods = 'methods' in result ? result.methods : []
  const target = { kind, seconds, user: draft.user }
  let text = loginFailure(result.code, methods, target)
  // Tailscale SSH는 없는 사용자를 끊는 것으로 알리기도 한다
  if (kind === 'tailscale-ssh' && !told && (result.code === 'closed' || result.code === 'timeout')) {
    text = { ...text, todo: [...(text.todo ?? []), checkUser(draft.user)] }
  }
  const custom = draft.auth.kind === 'agent' ? draft.auth.identityAgent : undefined
  if (state.agent?.sha1Only) text = loginFailure('rsa-sha1', methods, target)
  else if (state.agent?.held) text = AGENT_FAILURE.held
  // 서명하는 사이에 서버가 끊은 것은 agent의 탓이 아니다
  else if (state.agent?.signing && result.code === 'timeout') text = custom ? customAgentFailure('silent', custom) : AGENT_FAILURE.silent
  else if (state.agent?.refused && result.code === 'denied') text = custom ? customAgentFailure('refused', custom) : AGENT_FAILURE.refused
  // "닿지 못함"은 저절로 다시 로그인한다. 비밀번호나 키를 보낸 뒤라면 서버가 이 PC를 막을 수 있어 넣지 않는다
  const down = state.sent ? undefined : result.code === 'timeout' ? 'timeout' : result.code === 'closed' ? 'refused' : undefined
  // agent가 승인을 기다리는 중이었다. 다시 하면 승인 창이 또 뜬다
  const waitingAgent =
    Boolean(state.agent?.held) || (Boolean(state.agent?.signing || state.agent?.queued) && (result.code === 'timeout' || result.code === 'closed'))
  return {
    state: 'failed',
    ...(waitingAgent && { reason: 'agent-silent' as const }),
    ...(!waitingAgent && state.agent?.refused && result.code === 'denied' && { reason: 'agent-refused' as const }),
    ...text,
    hints: state.keyChanged ? [KEY_CHANGED, ...text.hints] : text.hints,
    ...(down && { down }),
    // 비밀번호를 보냈고 서버가 거절했다. 화면은 이때만 다시 넣게 한다
    ...((result.code === 'denied' || result.code === 'password-cut') && kind === 'password' && { reason: 'password-rejected' as const })
  }
}

/** 설정의 "연결 신호 간격"을 ssh2에 넘길 모양으로 */
export const keepaliveOf = (seconds: number): Keepalive => ({ intervalMs: seconds * secondMs, countMax: keepaliveCountMax })

/** 읽지 못해도 연결 확인은 통과다. 읽지 못했다고 적는다 */
const factsStep =
  (log: Recorder): Step =>
  async ({ draft, serverId, found, seconds, signal }) => {
    const server = { ...(serverId && { id: serverId }), name: draft.name.trim() || draft.host }
    const result = found.ssh && (await runCommand({ connection: found.ssh, server, log }, FACTS_COMMAND, { signal, timeoutMs: seconds * secondMs }))
    // 다른 키를 내밀어 끊긴 것은 "읽지 못함"이 아니다
    if (found.ssh?.keyChanged()) {
      const { hints, todo } = BLOCKED['changed-while-trusting']
      return { state: 'failed', blocked: 'changed-while-trusting', detail: CHANGED_DURING_FACTS, hints, todo }
    }
    const facts = result?.ok ? parseFacts(result.stdout) : undefined
    if (facts) {
      const { hostname, os, arch, uptime } = facts
      found.info = { hostname, os, arch, ...(uptime !== undefined && { bootedAt: Date.now() - uptime * secondMs }) }
    }
    return { state: 'ok', detail: facts ? describeFacts(facts) : FACTS_UNREAD }
  }

export const checkSteps = (options: CheckStepOptions): Steps => ({
  dns: dnsStep(options),
  port: portStep(options),
  'host-key': hostKeyStep(options),
  auth: authStep(options),
  facts: factsStep(options.log)
})

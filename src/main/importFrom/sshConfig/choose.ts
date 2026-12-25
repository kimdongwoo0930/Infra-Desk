// 해석한 설정 → 화면에 보일 서버 하나: 인증 고르기와 추가할 수 없는 이유
import { statSync } from 'node:fs'
import { checkTarget } from '../../../shared/rules/serverRules'
import { printable } from '../../../shared/rules/text'
import { notServerHosts } from '../../config/importFrom'
import { lockCommand } from '../../keys/keyCommands'
import { agentPipe } from '../../ssh/connection/agentSocket'
import { expandPath, tildify } from '../../system/paths'
import { platform } from '../../system/platform'
import { configPath, expandTokens, type Env } from './expand'
import type { Resolved } from './resolve'
import type { Blocked, ImportAuth, ImportHost } from '../../../shared/models/importFrom'

export interface ChooseContext {
  home: string
  env: Env
  localUser: string
}

const DEFAULT_KEYS = ['id_ed25519', 'id_ecdsa', 'id_rsa']

/** 있는지만 본다. 내용은 읽지 않는다 */
const isFile = (path: string): boolean => {
  if (!path) return false
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** 권한만 본다 */
function openKeyOf(path: string, home: string): ImportHost['openKey'] {
  const absolute = expandPath(path, home)
  if (!absolute || !platform().hasFileModes) return undefined
  try {
    if ((statSync(absolute).mode & 0o077) === 0) return undefined
  } catch {
    return undefined
  }
  const command = lockCommand(absolute)
  return command ? { command } : {}
}

interface KeyFile {
  /** 보여주고 저장하는 모양 */
  path: string
  exists: boolean
  public: boolean
}

/** IdentityAgent → 쓸 수 있는지와 소켓. socket이 없으면 이 PC의 기본 agent */
function agentOf(value: string | undefined, tokens: Record<string, string>, { home, env }: ChooseContext): { use: boolean; socket?: string } {
  if (value === undefined || value === 'SSH_AUTH_SOCK') return { use: true }
  if (value.toLowerCase() === 'none') return { use: false }
  const variable = /^\$([A-Za-z_]\w*)$/.exec(value)
  const expanded = variable ? (env[variable[1]!] ?? null) : expandTokens(value, tokens, env)
  // Windows의 파이프(\\.\pipe\…)는 파일 경로의 규칙을 지나지 않는다
  const pipe = expanded && platform().os === 'windows' ? agentPipe(expanded) : null
  const socket = pipe ?? (expanded ? configPath(expanded, home) : null)
  // 못 쓰는 값이면 다른 agent에게 묻지 않는다
  return socket ? { use: true, socket } : { use: false }
}

/** IdentitiesOnly인데 적은 키도 기본 키도 없다. 어느 키를 내밀지 정할 수 없다 */
const NO_KEY: Blocked = { reason: 'invalid', message: '쓸 키를 정할 수 없어요. config에 IdentityFile을 적어 주세요' }

function chooseAuth(found: Resolved, tokens: Record<string, string>, context: ChooseContext): { auth: ImportAuth; keyMissing: boolean; blocked?: Blocked } {
  const plain = (auth: ImportAuth, keyMissing = false) => ({ auth, keyMissing })
  const first = found.preferredAuthentications?.split(',')[0]?.trim().toLowerCase()
  if (found.pubkeyAuthentication?.toLowerCase() === 'no' || found.pubkeyAuthentication?.toLowerCase() === 'false' || first === 'password' || first === 'keyboard-interactive') {
    return plain({ kind: 'password' })
  }
  const fileOf = (path: string, shown: string): KeyFile => ({ path: tildify(path, context.home), exists: isFile(path), public: shown.endsWith('.pub') })
  const none = found.identityFiles.some((f) => f.toLowerCase() === 'none')
  const files = found.identityFiles
    .filter((f) => f.toLowerCase() !== 'none')
    .map((written): KeyFile => {
      const expanded = expandTokens(written, tokens, context.env)
      const path = expanded === null ? null : configPath(expanded, context.home)
      return path === null ? { path: written, exists: false, public: written.endsWith('.pub') } : fileOf(path, path)
    })
  const agent = agentOf(found.identityAgent, tokens, context)
  const named = found.identityAgent !== undefined && agent.use
  const withAgent = (publicKey?: string, missing = false) =>
    plain({ kind: 'agent', ...(agent.socket && { identityAgent: agent.socket }), ...(publicKey && { publicKey }) }, missing)

  const only = ['yes', 'true'].includes(found.identitiesOnly?.toLowerCase() ?? '')
  // IdentitiesOnly면 어떤 길로도 agent의 모든 키가 되지 않는다. 적은 것이 없으면 기본 키에서 정한다
  if (only && files.length === 0) {
    const defaults = DEFAULT_KEYS.map((name) => `${context.home}/.ssh/${name}`)
    const secret = none ? undefined : defaults.find(isFile)
    if (secret) return plain({ kind: 'key', path: tildify(secret, context.home) })
    const open = none || !agent.use ? undefined : defaults.map((path) => `${path}.pub`).find(isFile)
    if (open) return withAgent(tildify(open, context.home))
    return { ...plain({ kind: 'key', path: '' }), blocked: NO_KEY }
  }
  // 1. 공개키를 적었거나, 비밀 키 파일은 없고 agent를 따로 정했다
  if (files[0]?.public && agent.use) return withAgent(files[0].path, !files[0].exists)
  const privates = files.filter((f) => !f.public)
  const existing = privates.find((f) => f.exists)
  if (!existing && named) {
    const publicKey = files.map((f) => (f.public ? f.path : `${f.path}.pub`)).find((p) => isFile(configPath(p, context.home) ?? ''))
    // IdentitiesOnly인데 적은 키를 못 찾으면 agent의 다른 키로 넓히지 않는다
    if (publicKey || !only) return withAgent(publicKey)
  }
  // 2. 키 파일
  if (existing) return plain({ kind: 'key', path: existing.path })
  // 적은 키가 있으면 다른 키로 바꾸지 않는다
  const written = privates[0] ?? files[0]
  if (written) return plain({ kind: 'key', path: written.path }, true)
  // 3, 4. 아무것도 적지 않았으면 기본 키, 그다음 기본 agent
  if (!none) {
    const path = DEFAULT_KEYS.map((name) => `${context.home}/.ssh/${name}`).find(isFile)
    if (path) return plain({ kind: 'key', path: tildify(path, context.home) })
  }
  return agent.use ? withAgent() : plain({ kind: 'password' })
}

/** 안 보이거나 글의 방향을 바꾸는 글자. 이름이 다른 것처럼 보이게 할 수 있다 */
const isHidden = (value: string): boolean => value !== printable(value)

function blockedBy(host: string, port: number, user: string, alias: string, found: Resolved): Blocked | undefined {
  if (user.toLowerCase() === 'git' || notServerHosts.includes(host.replace(/\.$/, ''))) {
    return { reason: 'not-a-server', message: 'Git 전용' }
  }
  const invalid = (message: string): Blocked => ({ reason: 'invalid', message })
  if (found.unreadableBlock) return invalid('config에 읽지 못한 Host·Match 줄이 있어요. 그 줄을 고쳐 주세요')
  // 그 줄부터는 읽지 않았다. ProxyJump나 IdentitiesOnly가 빠졌을 수 있다. OpenSSH는 이런 파일을 쓰지 않는다
  if (found.unreadableLine) return invalid('읽지 못한 줄이 있어요. config의 그 줄을 고쳐 주세요')
  // 못 읽은 HostName 대신 Host 이름을 주소로 쓰면 다른 곳에 접속할 수 있다
  if (found.unreadableHost) return invalid('HostName 줄을 읽지 못했어요. config의 그 줄을 고쳐 주세요')
  if (found.hostName === null) return invalid('HostName에 쓸 수 없는 표시가 있어요. config의 HostName 줄을 고쳐 주세요')
  if (isHidden(alias)) return invalid('이름에 쓸 수 없는 글자가 있어요. config의 Host 줄을 고쳐 주세요')
  const wrong = isHidden(user) ? 'invalid-user' : isHidden(host) ? 'invalid-host' : checkTarget({ host, user, port })?.code
  if (Number.isNaN(port)) return invalid('포트가 숫자가 아니에요. config의 Port 줄을 고쳐 주세요')
  if (wrong === 'invalid-user') return invalid('사용자에 쓸 수 없는 글자가 있어요. config의 User 줄을 고쳐 주세요')
  if (wrong === 'invalid-host') return invalid('주소에 쓸 수 없는 글자가 있어요. config의 HostName 줄을 고쳐 주세요')
  if (wrong) return invalid('포트는 1~65535 사이여야 해요. config의 Port 줄을 고쳐 주세요')
  if (found.unreadableKey) return invalid('IdentityFile·IdentityAgent·IdentitiesOnly 줄을 읽지 못했어요. config의 그 줄을 고쳐 주세요')
  if (found.proxy !== undefined && found.proxy.toLowerCase() !== 'none') {
    return { reason: 'jump', message: found.proxyKind === 'proxycommand' ? '다른 프로그램을 거쳐 접속하는 서버예요' : '다른 서버를 거쳐 접속하는 서버예요' }
  }
  return undefined
}

export function toHost(alias: string, found: Resolved, context: ChooseContext): ImportHost {
  // OpenSSH처럼 소문자로
  const host = (found.hostName || alias).toLowerCase()
  const user = found.user ?? context.localUser
  const port = found.port === undefined ? 22 : /^\d+$/.test(found.port) ? Number(found.port) : NaN
  const tokens = { d: context.home, h: host, n: alias, r: user, u: context.localUser }
  const { blocked: noKey, ...chosen } = chooseAuth(found, tokens, context)
  const blocked = blockedBy(host, port, user, alias, found) ?? noKey
  const openKey = chosen.auth.kind === 'key' && !chosen.keyMissing ? openKeyOf(chosen.auth.path, context.home) : undefined
  return {
    alias,
    host,
    port,
    user,
    ...chosen,
    ...(found.user === undefined && { localUser: true }),
    ...(openKey && { openKey }),
    ...(blocked && { blocked })
  }
}

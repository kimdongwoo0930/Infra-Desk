// 이름 하나의 최종 설정. ssh_config(5)처럼 먼저 나온 값이 이기고 IdentityFile만 쌓인다.
// StrictHostKeyChecking과 UserKnownHostsFile은 일부러 따르지 않는다. 앱은 늘 지문을 확인한다.
// 시스템 설정(/etc/ssh/ssh_config)은 읽지 않는다
import { identityFilesMax, includeDepthMax, includeVisitsMax, patternMaxChars } from '../../config/importFrom'
import { isNetworkPath } from '../../system/paths'
import type { Clock } from './clock'
import { configPath, expandTokens, type Env } from './expand'
import type { Line } from './lines'
import { matchConditions, matchList } from './match'

export interface Resolved {
  /** `%h`를 바꾼 것. 못 쓰는 값이면 null, 안 적혔으면 undefined */
  hostName?: string | null
  /** 적힌 그대로 */
  port?: string
  user?: string
  /** 적힌 그대로. 겹치는 것은 하나 */
  identityFiles: string[]
  identityAgent?: string
  identitiesOnly?: string
  /** ProxyJump와 ProxyCommand 가운데 먼저 나온 것. 값이 none이면 거치지 않는다 */
  proxy?: string
  proxyKind?: 'proxyjump' | 'proxycommand'
  pubkeyAuthentication?: string
  preferredAuthentications?: string
  /** 어느 곳에 접속할지 정하는 HostName 줄을 읽지 못했다 */
  unreadableHost?: boolean
  /** 어느 키를 쓸지 정하는 줄을 읽지 못했다 */
  unreadableKey?: boolean
  /** 이 서버에 맞는 블록에 무엇인지 모르는 줄이 있다 */
  unreadableLine?: boolean
  /** 읽는 설정 어딘가에 깨진 Host·Match 줄이 있다. 어느 서버의 블록인지 알 수 없다 */
  unreadableBlock?: boolean
}

export interface ResolveContext {
  home: string
  env: Env
  localUser: string
  /** Include의 무늬 → 읽은 파일들. 없거나 못 읽은 파일은 빠진다 */
  include: (pattern: string) => { path: string; lines: Line[] }[]
  clock: Clock
}

const SINGLE = {
  port: 'port',
  user: 'user',
  identityagent: 'identityAgent',
  identitiesonly: 'identitiesOnly',
  pubkeyauthentication: 'pubkeyAuthentication',
  preferredauthentications: 'preferredAuthentications'
} as const

export function resolve(alias: string, root: { path: string; lines: Line[] }, context: ResolveContext, skipped: Set<string>): Resolved {
  const out: Resolved = { identityFiles: [] }
  const { home, env, localUser, clock } = context
  const identities = new Set<string>()
  const sshDir = `${home}/.ssh`
  let visits = 0
  /** OpenSSH처럼 맞는 블록에서 먼저 나온 값 하나. 그 뒤의 줄에만 쓴다 */
  let ignored: string[] | undefined
  const stack = new Set<string>()

  /** never: 맞지 않는 블록 안에서 Include한 파일. 그 안의 Host와 Match는 켜지지 않는다 */
  function walk(file: { path: string; lines: Line[] }, active: boolean, never: boolean, depth: number): void {
    stack.add(file.path)
    for (const { keyword, args, broken, unknown } of file.lines) {
      const value = args[0]!
      if (unknown !== undefined) {
        clock.check()
        if (ignored && matchList(unknown, ignored, () => clock.check())) continue
        if (active) out.unreadableLine = true
        // 앞에 붙은 안 보이는 빈칸은 빼고 본다. 맞지 않는 블록이 Include한 파일의 것은 켜지지 않는다
        if (!never && /^[^a-z0-9]*(host|match)/.test(unknown)) out.unreadableBlock = true
        // 새 블록의 시작일 수 있다. 뒤의 설정을 이 서버에 붙이지 않는다
        active = false
      } else if (keyword === 'host' && broken) {
        if (!never) out.unreadableBlock = true
        active = false
      } else if (keyword === 'host') {
        clock.check()
        active = !never && matchList(alias, args.filter((name) => name.length <= patternMaxChars), () => clock.check())
      } else if (keyword === 'match') {
        clock.check()
        const found = matchConditions(args, { alias, host: out.hostName || alias, user: out.user ?? localUser, localUser }, () => clock.check())
        if (found.skipped !== undefined && !never) skipped.add(found.skipped)
        active = !never && found.matched
      } else if (keyword === 'include') {
        if (depth >= includeDepthMax) continue
        for (const arg of args) {
          clock.check()
          const tokens = { h: out.hostName || alias, n: alias, d: home, r: out.user ?? localUser, u: localUser }
          const expanded = expandTokens(arg, tokens, env)
          const pattern = expanded === null ? null : isNetworkPath(expanded) ? expanded : configPath(expanded, home, sshDir)
          if (pattern === null) continue
          for (const next of context.include(pattern)) {
            if (stack.has(next.path) || visits >= includeVisitsMax) continue
            visits++
            walk(next, active, never || !active, depth + 1)
          }
        }
      } else if (!active) {
        continue
      } else if (keyword === 'ignoreunknown') {
        // 긴 무늬만 빼면 `!무늬`가 사라져 넓어진다. 하나라도 길면 아무것도 건너뛰지 않는다
        const patterns = value.toLowerCase().split(',')
        ignored ??= patterns.some((p) => p.length > patternMaxChars) ? [] : patterns
      } else if (broken) {
        if (keyword === 'hostname') out.unreadableHost = true
        else out.unreadableKey = true
      } else if (keyword === 'hostname') {
        if (out.hostName === undefined) out.hostName = expandTokens(value, { h: alias })
      } else if (keyword === 'identityfile') {
        if (identities.size < identityFilesMax && !identities.has(value)) {
          identities.add(value)
          out.identityFiles.push(value)
        }
      } else if (keyword === 'proxyjump' || keyword === 'proxycommand') {
        if (out.proxy === undefined) [out.proxy, out.proxyKind] = [args.join(' '), keyword]
      } else if (Object.hasOwn(SINGLE, keyword)) {
        const field = SINGLE[keyword as keyof typeof SINGLE]
        out[field] ??= value
      }
    }
    stack.delete(file.path)
  }

  walk(root, true, false, 0)
  return out
}

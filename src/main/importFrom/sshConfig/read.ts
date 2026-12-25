// ~/.ssh/config를 읽어 서버 목록을 만든다. 읽기만 하고, 설정에 적힌 명령은 실행하지 않는다
import { userInfo } from 'node:os'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Result } from '../../../shared/models/result'
import { fail } from '../../../shared/rules/serverRules'
import { hostsMax, hostsPerTurn, includeDepthMax, includeVisitsMax } from '../../config/importFrom'
import { platform } from '../../system/platform'
import { toHost } from './choose'
import { configPath, expandTokens, type Env } from './expand'
import { fileReader, globPaths, PROBLEM_TEXT } from './files'
import type { Line } from './lines'
import { resolve, type ResolveContext } from './resolve'
import type { SshConfigList } from '../../../shared/models/importFrom'

export interface ReadOptions {
  /** `system/env.ts`의 homeDir() */
  home: string
  env?: Env
  localUser?: string
  /** 파일 주인을 비교할 번호. Windows에는 없다 */
  uid?: number
}

interface File {
  path: string
  lines: Line[]
}

/** Host 줄에 무늬 없이 적힌 이름들을 줄마다 묶어서, 적힌 순서로 */
function namedHosts(root: File, context: ResolveContext): string[][] {
  const lines: string[][] = []
  const seen = new Set<string>()
  const stack = new Set<string>()
  let visits = 0
  const walk = (file: File, depth: number): void => {
    stack.add(file.path)
    for (const { keyword, args } of file.lines) {
      if (keyword === 'host') {
        const names = args.filter((name) => name && !/[*?!]/.test(name) && !seen.has(name) && Boolean(seen.add(name)))
        if (names.length > 0) lines.push(names)
      } else if (keyword === 'include' && depth < includeDepthMax) {
        for (const arg of args) {
          const expanded = expandTokens(arg, { d: context.home, u: context.localUser }, context.env)
          const pattern = expanded === null ? null : configPath(expanded, context.home, `${context.home}/.ssh`)
          if (pattern === null) continue
          for (const next of context.include(pattern)) {
            if (stack.has(next.path) || visits >= includeVisitsMax) continue
            visits++
            walk(next, depth + 1)
          }
        }
      }
    }
    stack.delete(file.path)
  }
  walk(root, 0)
  return lines
}

export async function readSshConfig({ home, env = process.env, localUser = userInfo().username, uid = process.getuid?.() }: ReadOptions): Promise<Result<SshConfigList>> {
  const path = platform().path.join(home, '.ssh', 'config')
  const files = fileReader(uid)
  const lines = files.load(path)
  if (lines === 'missing') return fail('not-found', '~/.ssh/config 파일이 없어요')
  if (typeof lines === 'string') return fail(lines, `~/.ssh/config ${PROBLEM_TEXT[lines]}`)

  const globbed = new Map<string, File[]>()
  const include = (pattern: string): File[] => {
    let found = globbed.get(pattern)
    if (!found) {
      found = globPaths(pattern).flatMap((file) => {
        const loaded = files.load(file)
        return typeof loaded === 'string' ? [] : [{ path: file, lines: loaded }]
      })
      globbed.set(pattern, found)
    }
    return found
  }
  const context: ResolveContext = { home, env, localUser, include }
  const root = { path, lines }
  const skipped = new Set<string>()
  const hosts: SshConfigList['hosts'] = []
  let done = 0
  let truncated = false
  const one = async (alias: string) => {
    if (++done % hostsPerTurn === 0) await nextTurn()
    return toHost(alias, resolve(alias, root, context, skipped), context)
  }

  for (const [first, ...rest] of namedHosts(root, context)) {
    if (done >= hostsMax) {
      truncated = true
      break
    }
    const main = await one(first!)
    hosts.push(main)
    // `Host mini 192.168.0.10`처럼 같은 서버를 부르는 다른 이름은 뺀다
    for (const alias of rest) {
      if (done >= hostsMax) {
        truncated = true
        break
      }
      const other = await one(alias)
      if (other.host !== main.host || other.port !== main.port || other.user !== main.user) hosts.push(other)
    }
  }
  return { ok: true, value: { hosts, skippedMatches: [...skipped], unread: files.unread, truncated } }
}

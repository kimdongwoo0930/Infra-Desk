// ~/.ssh/config를 읽어 서버 목록을 만든다. 읽기만 하고, 설정에 적힌 명령은 실행하지 않는다
import { userInfo } from 'node:os'
import type { Result } from '../../../shared/models/result'
import { fail } from '../../../shared/rules/serverRules'
import { aliasMaxChars, hostsMax, includeDepthMax, includeVisitsMax, readBudgetMs, readTurnMs } from '../../config/importFrom'
import { isNetworkPath } from '../../system/paths'
import { platform } from '../../system/platform'
import { pc } from '../../commands/pc'
import { toHost } from './choose'
import { createClock, TimeUp } from './clock'
import { configPath, expandTokens, homeAsTilde, type Env } from './expand'
import { fileReader, globPaths, rootProblemText } from './files'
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
  /** 읽는 데 쓰는 시간의 상한(ms) */
  budgetMs?: number
  /** 시험에서만 바꾼다. 시간을 재는 시계 */
  now?: () => number
}

interface File {
  path: string
  lines: Line[]
}

interface Named {
  /** 줄마다 묶어서, 적힌 순서로 */
  lines: string[][]
  /** 너무 길어서 뺀 이름의 수 */
  skipped: number
}

/** Host 줄에 무늬 없이 적힌 이름들. 시간이 지나면 거기까지 found에 남는다 */
async function namedHosts(root: File, context: ResolveContext, found: Named): Promise<void> {
  const seen = new Set<string>()
  const stack = new Set<string>()
  let visits = 0
  const walk = async (file: File, depth: number): Promise<void> => {
    stack.add(file.path)
    for (const { keyword, args } of file.lines) {
      context.clock.check()
      if (keyword === 'host') {
        const names = args.filter((name) => {
          if (!name || /[*?!]/.test(name) || seen.has(name)) return false
          seen.add(name)
          if (name.length <= aliasMaxChars) return true
          found.skipped++
          return false
        })
        if (names.length > 0) found.lines.push(names)
      } else if (keyword === 'include' && depth < includeDepthMax) {
        for (const arg of args) {
          await context.clock.pause()
          context.clock.check()
          const expanded = expandTokens(homeAsTilde(arg), { d: context.home, u: context.localUser }, context.env)
          if (expanded === null) continue
          const files = visits < includeVisitsMax ? context.include(expanded) : []
          if (files === null) visits++
          for (const next of files ?? []) {
            if (stack.has(next.path) || visits >= includeVisitsMax) continue
            visits++
            await walk(next, depth + 1)
          }
        }
      }
    }
    stack.delete(file.path)
  }
  await walk(root, 0)
}

/** 예상 못 한 오류도 실패로 돌려준다. 던지면 화면이 "읽는 중"에 멈춘다 */
export async function readSshConfig(options: ReadOptions): Promise<Result<SshConfigList>> {
  try {
    return await readConfig(options)
  } catch {
    // 오류의 글에는 config의 값이 섞일 수 있어 넘기지 않는다
    return fail('unreadable', '~/.ssh/config를 읽다가 문제가 생겼어요')
  }
}

async function readConfig({ home, env = process.env, localUser = userInfo().username, uid = process.getuid?.(), budgetMs = readBudgetMs, now }: ReadOptions): Promise<Result<SshConfigList>> {
  const path = platform().path.join(home, '.ssh', 'config')
  const files = fileReader(uid)
  const lines = files.load(path)
  if (lines === 'missing') return fail('not-found', '~/.ssh/config 파일이 없어요')
  if (typeof lines === 'string') {
    const command = lines === 'unsafe' || lines === 'denied' ? pc().keys.lockSshConfig : undefined
    return { ...fail(lines, rootProblemText(lines)), ...(command && { command }) }
  }

  // 이름을 모으는 데는 절반까지만. 모은 이름을 해석할 시간을 남긴다
  const gathering = createClock(budgetMs / 2, readTurnMs, now)
  const clock = createClock(budgetMs, readTurnMs, now)
  let current = gathering
  const globbed = new Map<string, File[]>()
  const include = (written: string): File[] | null => {
    // 네트워크인지는 적힌 글로 본다. 홈 폴더가 네트워크에 있으면 `~/`와 상대 경로를 푼 결과도 네트워크 모양이다
    if (isNetworkPath(written)) {
      files.block(written)
      return null
    }
    const pattern = configPath(written, home, `${home}/.ssh`)
    if (pattern === null) return []
    let found = globbed.get(pattern)
    if (!found) {
      found = []
      for (const file of globPaths(pattern, current)) {
        current.check()
        const loaded = files.load(file)
        if (typeof loaded !== 'string') found.push({ path: file, lines: loaded })
      }
      globbed.set(pattern, found)
    }
    return found
  }
  const context: ResolveContext = { home, env, localUser, include, clock: gathering }
  const root = { path, lines }
  const skipped = new Set<string>()
  const hosts: SshConfigList['hosts'] = []
  const named: Named = { lines: [], skipped: 0 }
  let done = 0
  let truncated = false
  let timedOut = false
  /** 시간이 지난 것만 삼키고 알린다 */
  const inTime = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work()
    } catch (error) {
      if (!(error instanceof TimeUp)) throw error
      timedOut = true
    }
  }
  await inTime(() => namedHosts(root, context, named))

  current = context.clock = clock
  const one = async (alias: string) => {
    done++
    await clock.pause()
    clock.check()
    return toHost(alias, resolve(alias, root, context, skipped), context)
  }

  await inTime(async () => {
    for (const [first, ...rest] of named.lines) {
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
  })
  return {
    ok: true,
    value: { hosts, skippedMatches: [...skipped], unread: files.unread, unreadMore: files.unreadMore(), droppedLines: files.dropped() + named.skipped, truncated, timedOut }
  }
}

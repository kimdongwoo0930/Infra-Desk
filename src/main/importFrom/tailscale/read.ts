// 이 PC의 tailscale에게 기기 목록을 묻는다. `status --json` 하나만 부른다. 켜고 끄는 명령은 두지 않는다.
// 서버에서 실행하는 명령이 아니라서 명령 기록에 남기지 않고, 출력은 어디에도 남기지 않는다
import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { tailscaleOutputMaxBytes, tailscalePaths, tailscaleTimeoutMs } from '../../config/importFrom'
import { platform } from '../../system/platform'
import { parseStatus } from './parse'
import type { TailscaleList } from '../../../shared/models/importFrom'

export interface TailscaleOptions {
  /** 시험에서만 바꾼다 */
  paths?: readonly string[]
  env?: Record<string, string | undefined>
  localUser?: string
  timeoutMs?: number
}

/** 프로그램에 넘기는 환경. 나머지는 넘기지 않는다 */
const PASSED = ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'SystemRoot', 'windir', 'ProgramData', 'ProgramFiles', 'USERPROFILE', 'LOCALAPPDATA', 'TEMP', 'TMP']

export function tailscaleCandidates(env: Record<string, string | undefined>): readonly string[] {
  const { os, path } = platform()
  if (os !== 'windows') return tailscalePaths[os]
  return [path.join(env['ProgramFiles'] || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
}

export function runnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function run(file: string, { env = process.env, localUser = userInfo().username, timeoutMs = tailscaleTimeoutMs }: TailscaleOptions, signal: AbortSignal): Promise<TailscaleList> {
  const passed = Object.fromEntries(PASSED.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])))
  if (platform().os !== 'windows') passed['PATH'] = '/usr/bin:/bin'
  // 맥 앱 안의 실행 파일은 이것이 없으면 창을 띄운다
  passed['TAILSCALE_BE_CLI'] = '1'
  return new Promise((resolve) => {
    execFile(
      file,
      ['status', '--json'],
      { env: passed, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: tailscaleOutputMaxBytes, windowsHide: true, signal },
      (error, stdout) => {
        const failure = error as (Error & { code?: unknown; killed?: boolean }) | null
        // 시간 넘김(우리가 죽임), 출력 상한, 취소
        if (failure && (failure.killed || failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || failure.name === 'AbortError')) {
          return resolve({ state: 'unreadable' })
        }
        if (failure?.code === 'ENOENT') return resolve({ state: 'not-installed' })
        const parsed = parseStatus(stdout, localUser)
        if (parsed) return resolve(parsed)
        // 실행은 됐는데 JSON 없이 실패로 끝났으면 꺼진 것. code가 글이면 실행하지 못한 것
        resolve({ state: typeof failure?.code === 'number' ? 'off' : 'unreadable' })
      }
    )
  })
}

/** 동시에 여러 번 불러도 프로그램은 하나만 돈다. 기다리는 쪽이 모두 그만두면 프로세스를 끝낸다 */
export function createTailscaleReader(options: TailscaleOptions = {}) {
  let shared: { result: Promise<TailscaleList>; stop: AbortController; waiting: number } | undefined

  return function read(signal?: AbortSignal): Promise<TailscaleList> {
    if (signal?.aborted) return Promise.resolve({ state: 'unreadable' })
    const file = (options.paths ?? tailscaleCandidates(options.env ?? process.env)).find(runnable)
    if (!file) return Promise.resolve({ state: 'not-installed' })
    if (!shared) {
      const stop = new AbortController()
      const entry = { stop, waiting: 0, result: run(file, options, stop.signal) }
      shared = entry
      void entry.result.finally(() => {
        if (shared === entry) shared = undefined
      })
    }
    const current = shared
    current.waiting++
    if (!signal) return current.result
    return new Promise((resolve) => {
      const leave = (): void => {
        resolve({ state: 'unreadable' })
        if (--current.waiting > 0) return
        if (shared === current) shared = undefined
        current.stop.abort()
      }
      signal.addEventListener('abort', leave, { once: true })
      void current.result.then((value) => {
        signal.removeEventListener('abort', leave)
        resolve(value)
      })
    })
  }
}

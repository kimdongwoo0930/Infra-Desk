// 서버에 따로 띄운 일(compose, 이미지 받기)을 main에서 따라가는 것: 출력을 줄로 모으고, 도는 중에 끊기면
// 다시 붙을 수 있을 때 이어 본다. 일하던 자리는 메모리에만 있어서 앱이 켜진 동안만이다. Electron을 가져오지 않는다
import { sameServerKey } from '../ssh/files/bound'
import { StringDecoder } from 'node:string_decoder'
import type { Lost, Resumed } from '../../shared/models/containers'
import { cleanLine } from '../../shared/rules/logs'
import { containerComposeLineMaxChars, containerComposeLinesMax, containerComposePushMs, containerDetachedKeepSec, containerReattachMs, containerReattachTries } from '../config/containers'
import type { Clock } from '../monitoring/monitor'
import type { ComposeEnd } from './composeFollow'
import type { ComposeRunning, Place } from './reader'
import type { ContainersWatch } from './watch'

export type JobClock = Pick<Clock, 'now' | 'mono' | 'after'>

export const realClock: JobClock = {
  now: Date.now,
  mono: () => performance.now(),
  after: (ms, work) => {
    const timer = setTimeout(work, ms)
    timer.unref()
    return () => clearTimeout(timer)
  }
}

export interface Lines {
  lines: string[]
  /** 앞에서 버린 줄 수 */
  dropped: number
}

export interface Collector {
  data(chunk: Buffer): void
  end(): void
  push(): void
}

/** 출력을 줄로 모아 into에 담고, 가끔 알린다. before는 첫 출력이 오기 직전에 */
export function collect(into: Lines, changed: () => void, clock: JobClock, before?: () => void): Collector {
  let rest = ''
  let first = before
  // 조각 사이에서 한글이 깨지지 않게
  const decoder = new StringDecoder('utf8')
  let waiting: (() => void) | undefined
  const push = (): void => {
    waiting?.()
    waiting = undefined
    changed()
  }
  const add = (line: string): void => {
    // 같은 줄을 덮어 쓴 것은 마지막만
    const shown = cleanLine(line.slice(line.lastIndexOf('\r', line.length - 2) + 1).replace(/\r$/, ''), containerComposeLineMaxChars).text.trimStart()
    if (!shown) return
    into.lines.push(shown)
    if (into.lines.length > containerComposeLinesMax) {
      into.lines.shift()
      into.dropped++
    }
    waiting ??= clock.after(containerComposePushMs, push)
  }
  return {
    data(chunk) {
      first?.()
      first = undefined
      const parts = (rest + decoder.write(chunk)).split('\n')
      rest = parts.pop()!.slice(-containerComposeLineMaxChars * 2)
      for (const line of parts) add(line)
    },
    end() {
      rest += decoder.end()
      if (rest) add(rest)
      rest = ''
      push()
    },
    push
  }
}

export interface Job {
  serverId: string
  /** 시작할 때의 서버(주소, 계정, 호스트 키). 달라졌으면 이어 붙지 않는다 */
  server: string
  /** 다시 읽으면 처음부터 오므로 앞의 출력을 비운다 */
  into: Lines
  /** 화면에 다시 보낸다 */
  changed(): void
  lost(state: Lost | undefined): void
  /** end가 없으면 끝을 모른다 */
  finish(end: ComposeEnd | undefined, root: boolean): void
  /** 다시 붙어 기다리는 시간 */
  waitMs?: number
}

interface Waiting {
  job: Job
  place: Place
  /** 붙는 중. 그사이의 [결과 보기]는 이 답을 같이 받는다 */
  trying?: Promise<Resumed>
  fails: number
  /** 끊긴 때 */
  lostAt: number
  /** 붙어 있는데 안 됐던 연결의 reader. 다른 것이 되면 새로 붙은 것이다 */
  tried?: object
  /** 비밀번호를 넣어야 하거나 여러 번 안 됐다. 저절로 하지 않는다 */
  held?: true
  cancel?: () => void
}

export function createDetached({ watch, clock = realClock }: { watch: () => Pick<ContainersWatch, 'compose' | 'serverKey'> | undefined; clock?: JobClock }) {
  const waiting = new Map<string, Waiting>()

  /** prior는 다시 붙기 전까지 받은 줄 수와 그때까지 안 된 횟수 */
  function follow(key: string, job: Job, running: ComposeRunning, out: Collector, again: boolean, prior?: { count: number; fails: number; lostAt: number; reader: object }): void {
    void running.done
      .then((end) => {
        const place = running.place()
        out.end()
        if (end === undefined && place) {
          // 붙었지만 새 출력도 끝도 없이 또 끊긴 것은 안 된 것으로 센다. 그러지 않으면 끝없이 붙는다(root면 sudo 기록도)
          const idle = prior !== undefined && job.into.dropped + job.into.lines.length <= prior.count
          const one: Waiting = { job, place, fails: idle ? prior.fails + 1 : 0, lostAt: idle ? prior.lostAt : clock.now(), ...(idle && { tried: prior.reader }) }
          waiting.set(key, one)
          if (one.fails >= containerReattachTries) {
            one.held = true
            return job.lost('held')
          }
          job.lost('waiting')
          return later(key, one)
        }
        // 다시 붙었는데 폴더가 없다(오래돼 지워짐): 끝을 모른다
        job.finish(again && end && 'word' in end ? undefined : end, place?.root ?? false)
      })
      .catch(() => {})
  }

  function later(key: string, one: Waiting): void {
    one.cancel?.()
    one.cancel = clock.after(containerReattachMs, () => void attempt(key, true))
  }

  function attempt(key: string, passive: boolean): Promise<Resumed> {
    const one = waiting.get(key)
    // 그사이 이어 붙었거나 끝났다
    if (!one) return Promise.resolve({ state: passive ? 'failed' : 'started' })
    if (one.trying) return one.trying
    const mine = trial(key, one, passive).finally(() => {
      if (one.trying === mine) delete one.trying
    })
    // trial이 바로 끝난 것(아직 안 붙음)은 남기지 않는다
    one.trying = mine
    return mine
  }

  async function trial(key: string, one: Waiting, passive: boolean): Promise<Resumed> {
    const { job, place } = one
    if (!sameServerKey(job.server, watch()?.serverKey(job.serverId))) {
      one.cancel?.()
      waiting.delete(key)
      job.finish(undefined, place.root)
      return { state: 'failed' }
    }
    const reader = watch()?.compose(job.serverId, passive)
    // 연결이 새로 붙으면 일반 권한의 것은 처음부터 센다. root는 할 때마다 sudo 기록이 남아 그대로
    if (one.tried && one.tried !== reader && !place.root) {
      one.fails = 0
      delete one.tried
      if (one.held) {
        delete one.held
        job.lost('waiting')
      }
    }
    if (passive && one.held) return { state: 'password' }
    // 아직 붙지 않았다
    if (!reader) {
      // 서버가 결과를 두는 시간이 지나면 주기로는 그만 본다. 다시 붙으면 sync가 한 번 더 본다
      if (clock.now() - one.lostAt <= containerDetachedKeepSec * 1000) later(key, one)
      else one.cancel?.()
      return { state: 'failed' }
    }
    const count = job.into.dropped + job.into.lines.length
    const out = collect(job.into, job.changed, clock, () => {
      job.into.lines.length = 0
      job.into.dropped = 0
    })
    const got = await reader.attach(place, out.data, passive, job.waitMs).catch(() => ({ state: 'failed' as const }))
    if (waiting.get(key) !== one) return { state: 'failed' }
    if (got.state === 'started') {
      one.cancel?.()
      waiting.delete(key)
      job.lost(undefined)
      follow(key, job, got, out, true, { count, fails: one.fails, lostAt: one.lostAt, reader })
      return { state: 'started' }
    }
    // 해 보는 동안 연결이 새로 붙었으면 그 소식은 지나갔다. 간격을 기다리지 않고 바로
    const now = watch()?.compose(job.serverId, true)
    if (got.state === 'failed' && now && now !== reader) {
      one.tried = reader
      return trial(key, one, passive)
    }
    if (got.state === 'failed') {
      one.tried = reader
      // 서버가 결과를 두는 시간이 지났으면 더 해도 알 수 없다
      if (clock.now() - one.lostAt > containerDetachedKeepSec * 1000) {
        one.cancel?.()
        waiting.delete(key)
        job.finish(undefined, place.root)
        // 끝을 모른다고 화면에 보냈다. 다시 눌러 달라고 하지 않게
        return { state: 'started' }
      }
    }
    // 여러 번 안 되면 저절로는 그만한다(할 때마다 명령 기록이, root면 sudo 기록도 남는다)
    const held = got.state === 'password' || ++one.fails >= containerReattachTries
    if (held) one.held = true
    else delete one.held
    job.lost(got.state === 'password' ? 'password' : held ? 'held' : 'waiting')
    if (!held) later(key, one)
    return { state: got.state }
  }

  return {
    /** 막 시작한 것을 따라간다 */
    follow: (key: string, job: Job, running: ComposeRunning, out: Collector): void => follow(key, job, running, out, false),
    /** [결과 보기] */
    resume: (key: string): Promise<Resumed> => attempt(key, false),
    /** 그 서버의 관리자 비밀번호를 넣었다. 비밀번호를 기다리던 것을 모두 이어 붙는다 */
    unlocked(serverId: string): void {
      for (const [key, one] of [...waiting]) {
        if (one.job.serverId !== serverId || !one.held || !one.place.root) continue
        one.fails = 0
        delete one.held
        void attempt(key, true)
      }
    },
    /** 연결이나 서버 목록이 바뀌었다 */
    sync(): void {
      for (const key of [...waiting.keys()]) void attempt(key, true)
    }
  }
}

export type Detached = ReturnType<typeof createDetached>

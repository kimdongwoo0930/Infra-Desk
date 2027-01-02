// 연결 하나의 컨테이너를 읽는다. 처음에 docker가 어떤지 알아보고(되면 기억), 목록과 사용량을 따로 읽는다.
// 일반 권한으로 하고, 권한이 없으면 열린 포트의 이름과 같은 규칙이다: 묻지 않는 sudo나 기억한 비밀번호가 있으면 그것으로,
// 없으면 비밀번호가 필요하다고만 알린다. 관리자 권한으로는 root의 글 하나를 열어 두고 낱말만 보낸다(서버의 sudo 기록에 한 줄).
// 읽는 간격은 부르는 쪽(watch.ts)이 정한다. Electron을 가져오지 않는다
import { setTimeout as delay } from 'node:timers/promises'
import type { ChangeResult, ContainerList, ContainersFailure, ContainerUsages, DockerUnavailable, RunResult } from '../../shared/models/containers'
import type { Server } from '../../shared/models/server'
import { changeOf, type ChangeRequest } from '../commands/containers/common/change'
import type { Looked, RunCreate, RunLook } from '../commands/containers/common/create'
import type { LogLimits, LogScriptRequest } from '../commands/containers/common/logs'
import { composeOverrideScript, type ComposeStack, type ComposeUnnamed, type ComposeUpRequest } from '../commands/containers/common/compose'
import type { PipeLimits, Word } from '../commands/containers/common/session'
import type { DockerPlaces } from '../commands/containers/places'
import { openStdinScript, runScript, type Script } from '../commands/run'
import { containerChangeTimeoutMs, containerComposeTimeoutMs, containerComposeBuildTimeoutMs, containerEnvMaxBytes, containerFindTimeoutMs, containerListTimeoutMs, containerLogOpenTimeoutMs, containerOutputMaxBytes, containerProbeTimeoutMs, containerSaidMaxChars, containersMax, containerStatsTimeoutMs, containerRootTurnCheckMs, containerRevivalTimeoutMs, containerRunTimeoutMs } from '../config/containers'
import type { Recorder } from '../log/record'
import type { Admin, Pipe } from '../ssh/admin/admin'
import { SudoError } from '../ssh/admin/sudo'
import type { VerifiedConnection } from '../ssh/connection/client'
import type { ClientChannel } from 'ssh2'
import { cleanLine } from '../../shared/rules/logs'
import { docker } from './docker/tool'
import type { Following } from '../commands/containers/common/detach'
import { followCompose, type ComposeEnd, type ComposeFollow } from './composeFollow'
import { commandOf } from './composePlan'
import { createWordPipe, type WordPipe } from './pipe'
import { createRest, type Rest } from './rest'
import { runTrouble } from './troubles'
import type { ContainerTool, Env, Images, Probe, Revival } from './tool'

export const RESTARTED = '그사이 다시 켜졌던 컨테이너라 지우지 않았어요. 목록에서 확인해 주세요'
export const CRASHED_LONG_AGO = '바로 꺼진 지 오래돼 지우지 않았어요. 목록에서 확인해 주세요'

export interface ContainerReaderOptions {
  server: Server
  connection: VerifiedConnection
  /** 기본값이 없다. 앱은 dockerPlaces(), 시험은 늘 가짜의 자리를 준다 */
  places: DockerPlaces
  admin: Pick<Admin, 'pipe' | 'probe' | 'hasPassword' | 'script' | 'follow' | 'verify'>
  /** failuresOnly로 감싼 것을 준다. 관리자 권한의 통로를 연 것은 admin이 늘 적는다 */
  log: Recorder
  /** 로그와 환경변수처럼 사용자가 여는 것은 된 것도 적는다. 출력은 적지 않는다. 없으면 log */
  record?: Recorder
  /** 시험만 작은 값 */
  logLimits?: LogLimits
  /** 서버마다 하나. 다시 붙을 때 같은 것을 준다 */
  rest?: Rest
  tool?: ContainerTool
  /** 시험만 작은 값 */
  timeouts?: Partial<typeof TIMEOUTS>
  pipeLimits?: PipeLimits
}

const TIMEOUTS = { probeMs: containerProbeTimeoutMs, listMs: containerListTimeoutMs, statsMs: containerStatsTimeoutMs, logMs: containerLogOpenTimeoutMs, changeMs: containerChangeTimeoutMs, composeMs: containerComposeTimeoutMs, buildMs: containerComposeBuildTimeoutMs, findMs: containerFindTimeoutMs, runMs: containerRunTimeoutMs, revivalMs: containerRevivalTimeoutMs }

/** 흐르는 로그를 받는 곳 */
export interface LogSink {
  data(chunk: Buffer): void
  /** 채널이 닫혔다. 우리가 닫은 것이면 부르지 않는다 */
  /** root로 여는 차례를 기다린다. ms 뒤에 연다 */
  waiting?(ms: number): void
  /** cut: 우리가 버린 것이 아니라 서버 쪽에서 닫혔다 */
  closed(cut?: boolean): void
}

export interface LogChannel {
  state: 'ok'
  /** 읽는 속도를 늦추는 데에만 쓴다 */
  channel: Pick<ClientChannel, 'pause' | 'resume'>
  close(reason?: string): void
}

interface Found {
  state: 'ok'
  path: string
  host: string
  /** 관리자 통로로 읽는다(로그인이 root인 것은 아니다) */
  sudo: boolean
  root: boolean
  client: string
  server: string
}

type Problem = DockerUnavailable | ContainersFailure

const failed = (why: ContainersFailure['why'] = 'failed'): ContainersFailure => ({ state: 'failed', why })

/** docker가 한 말을 화면의 두 줄로. 흔한 것은 우리 말로 */
export function saidOf(lines: readonly string[], max = containerSaidMaxChars): string | undefined {
  const text = lines.join('\n')
  const port = /(?:Bind for|listen (?:tcp|udp)[46]?) \S*?:(\d{1,5})(?:\s+failed:|: bind:)[^\n]*(?:already allocated|already in use)/.exec(text)?.[1]
  if (port) return `${port}번 포트를 이미 쓰고 있어요`
  if (/No such container/i.test(text)) return '그사이 없어진 컨테이너예요'
  // 삭제하려는데 그사이 켜졌다
  if (/cannot remove (?:a )?(?:running|paused|restarting) container|cannot remove container[^\n]*container is (?:running|paused|restarting)/i.test(text)) return '켜져 있어서 지우지 못했어요'
  const shown = lines.slice(0, 2).map((line) => cleanLine(line, max).text.trim()).join('\n')
  // 잘랐으면 …로 알린다
  const cut = shown.length > max || lines.slice(2).some((line) => line.trim())
  return (cut ? `${shown.slice(0, max - 1).trimEnd()}…` : shown) || undefined
}

export type ComposeProblem = { state: 'password' } | { state: 'failed' }

/** 끊긴 일이 서버에서 돌던 자리. main의 메모리에만 둔다 */
export interface Place {
  dir: string
  root: boolean
  /** 이어 봐서 끝을 보면 같은 것으로 한 줄 더 적는다 */
  what?: Followed
}

export interface Followed {
  risk: 'change' | 'danger'
  label: string
  command: string
}

export interface ComposeRunning {
  state: 'started'
  /** 끝을 못 봤으면(시간, 끊김) undefined. 서버에서는 계속 간다 */
  done: Promise<ComposeEnd | undefined>
  /** 끊긴 뒤 다시 붙을 자리. 서버가 시작을 알리기 전에는 없다 */
  place(): Place | undefined
}

export interface ShellTarget {
  state: 'ok'
  path: string
  host: string
  places: DockerPlaces
  sudo: boolean
}

export function createContainerReader({ server, connection, places, admin, log, record = log, logLimits, rest = createRest(), tool = docker, timeouts, pipeLimits }: ContainerReaderOptions) {
  // 빠뜨리고 켜면 이 컴퓨터의 docker를 찾는 일이 생긴다
  if (!places?.dirs.length || !places.system.length) throw new TypeError('docker를 찾을 곳이 필요해요')
  const stop = new AbortController()
  const wait = { ...TIMEOUTS, ...timeouts }
  const target = { connection, server: { id: server.id, name: server.name }, log }
  let found: Found | undefined
  let detecting: Promise<Found | Problem> | undefined
  /** 이 연결에서 처음 본 소켓. context가 바뀌어도 여기만 본다 */
  let pinned: string | undefined
  /** 열어 둔 관리자 통로 */
  let held: Pipe<WordPipe> | undefined
  let reopening: Promise<Found | Problem> | undefined
  /** 이 연결에서 마지막으로 안 된 관리자 권한의 결과. 있으면 여는 것을 적지 않고, 다른 결과일 때만 적는다 */
  let failedAs: string | undefined
  /** 열어 둔 로그. 닫는 것 */
  const streams = new Set<(reason?: string) => void>()
  /** 연결이 끊겼다. 그래서 안 된 것은 서버의 sudo 탓이 아니다 */
  let gone = false
  /** 알아볼 때와 달리 sudo가 묻지 않았다 */
  let silentSudo = false
  connection.onClose(() => (gone = true))

  /** 센 통로는 다시 세지 않는다 */
  const counted = new WeakSet<Pipe<WordPipe>>()
  /** 서버가 닫은 것이면 센다 */
  const check = (pipe: Pipe<WordPipe>): void => {
    if (stop.signal.aborted || !pipe.dropped() || counted.has(pipe)) return
    counted.add(pipe)
    rest.dropped()
  }

  const composeProblem = (problem: Problem): ComposeProblem => (problem.state === 'denied' && problem.sudo === 'password' ? { state: 'password' } : { state: 'failed' })

  /** 사용자가 누른 것 하나를 목록과 같은 권한으로 보내고 답을 받는다 */
  /** passive: 저절로 하는 것이라 기억한 비밀번호의 쓴 때를 미루지 않는다 */
  async function asUser(script: (at: Found) => Script, passive = false, timeoutMs = wait.listMs): Promise<string | ComposeProblem> {
    const at = await detect()
    if (at.state !== 'ok') return composeProblem(at)
    if (!at.sudo) {
      const answer = await send(script(at), timeoutMs)
      return typeof answer === 'string' ? answer : { state: 'failed' }
    }
    const no = await barred()
    if (no) return composeProblem(no)
    try {
      const ran = await admin.script(server, connection, script(at), { signal: stop.signal, timeoutMs }, { passive, maxBytes: containerOutputMaxBytes })
      return ran.ok && ran.exit === 0 ? ran.stdout : { state: 'failed' }
    } catch (error) {
      return error instanceof SudoError && (error.kind === 'wrong' || error.kind === 'need-password') ? { state: 'password' } : { state: 'failed' }
    }
  }

  /** 서버에 따로 띄우는 일을 보내고 따라 읽는다. 끝은 command 한 줄로만 적는다(출력은 적지 않는다) */
  async function startFollowed(sudo: boolean, { script, mark }: Following, output: (chunk: Buffer) => void, timeoutMs: number, what: Followed): Promise<ComposeRunning | ComposeProblem> {
    const began = performance.now()
    const note = (result: 'ok' | 'refused' | 'lost' | 'timeout', exit?: number): void =>
      record.record({ server: target.server, requester: 'user', ...what, result, ...(exit !== undefined && { exit }), ms: Math.round(performance.now() - began) })
    let follow: ComposeFollow | undefined
    const attach = (channel: ClientChannel, first: Buffer): ComposeFollow => (follow = followCompose(channel, first, mark, output, timeoutMs))
    try {
      if (sudo) {
        const no = await barred()
        if (no) return composeProblem(no)
        await admin.follow(server, connection, script, attach)
      } else {
        // 입력은 열어 둔다: 끝까지 받았다는 답을 보낸다
        const opened = await openStdinScript({ ...target, log: { record: () => {} } }, script, wait.logMs)
        if (typeof opened === 'string') {
          note(opened === 'refused' ? 'refused' : 'lost')
          return { state: 'failed' }
        }
        attach(opened, Buffer.alloc(0))
      }
    } catch (error) {
      note('refused')
      if (error instanceof SudoError && (error.kind === 'wrong' || error.kind === 'need-password')) return { state: 'password' }
      return { state: 'failed' }
    }
    const done = follow!.done.then((end) => {
      if (!end) note('lost')
      else if ('unseen' in end) note(end.unseen === 'late' ? 'timeout' : 'lost')
      else if ('word' in end) note('refused')
      else note('ok', end.code)
      return end
    })
    const dir = follow!.dir
    return { state: 'started', done, place: () => { const at = dir(); return at === undefined ? undefined : { dir: at, root: sudo, what } } }
  }

  /** 열려 있는 통로 */
  const opened = (): Pipe<WordPipe> | undefined => (held && !held.closed() ? held : undefined)

  const release = (reason?: string): void => {
    held?.close(reason)
    held = undefined
  }

  /** 글 하나를 일반 권한으로 보낸다(root로 로그인한 것도 여기) */
  async function send(script: Script, timeoutMs: number, { log: to = log, maxBytes = containerOutputMaxBytes } = {}): Promise<string | Problem> {
    const result = await runScript({ ...target, log: to }, script, { signal: stop.signal, timeoutMs, maxBytes })
    if (stop.signal.aborted) return failed('lost')
    if (!result.ok && result.code === 'timeout') {
      rest.slow()
      return failed('timeout')
    }
    // 같은 답이 또 온다. 바로 다시 읽지 않는다
    if (!result.ok && result.code === 'too-big') rest.slow()
    if (!result.ok) return failed(result.code === 'lost' || result.code === 'cancelled' ? 'lost' : result.code === 'too-big' ? 'too-big' : 'failed')
    return result.exit === 0 ? result.stdout : failed()
  }

  async function ask(): Promise<Probe | Problem> {
    const answer = await send(tool.probe(places, pinned), wait.probeMs)
    return typeof answer === 'string' ? read(answer) : answer
  }

  function read(answer: string): Probe | Problem {
    const probe = tool.readProbe(answer)
    if (!probe) return failed()
    if (probe.why === 'no-timeout') return failed('no-timeout')
    if (probe.why !== 'slow') return probe
    rest.slow()
    return failed('timeout')
  }

  function judge(probe: Probe, sudo: boolean): Found | Problem {
    // sudo로 돌았는데 root가 아니면 아무것도 믿지 않는다
    if (sudo && !probe.root) return failed()
    if (probe.podman) return { state: 'podman' }
    if (!probe.path) {
      // 있는데 root로 돌리기에는 믿을 수 없다
      if (probe.untrusted) return { state: 'denied', sudo: 'none' }
      return { state: 'none', searched: ['PATH', ...places.dirs] }
    }
    const { host } = probe
    if (host !== undefined && !host.startsWith('unix:///')) {
      const over = /^(ssh|tcp):\/\//.exec(host)?.[1]
      return over ? { state: 'remote', over: over as 'ssh' | 'tcp' } : failed()
    }
    if (host === undefined) return failed()
    if (probe.why === 'denied') return { state: 'denied', sudo: 'none' }
    if (probe.why === 'down') return { state: 'down' }
    if (probe.why || !probe.client || !probe.server) return failed()
    // 된 것만 기억한다. 죽은 소켓을 기억하면 context를 고쳐도 다시 붙기 전까지 그곳만 본다
    if (!probe.root) pinned = host
    return { state: 'ok', path: probe.path, host, sudo, root: probe.root, client: probe.client, server: probe.server }
  }

  /** root는 시스템의 소켓만 읽는다. 다른 소켓에서 거절된 것을 root로 읽으면 다른 데몬을 보게 된다 */
  const systemSocket = (host: string): boolean => [places.rootSocket, '/var/run/docker.sock', '/run/docker.sock'].some((socket) => host === `unix://${socket}`)

  /** 관리자 통로를 열고 첫 답(알아본 것)을 읽는다. 시작하지 못하면 SudoError */
  async function openPipe(how: Parameters<Admin['pipe']>[4]): Promise<Found | Problem> {
    release()
    const quiet = failedAs !== undefined
    const began = performance.now()
    const wanted = (): boolean => !stop.signal.aborted && (how?.wanted?.() ?? true)
    /** 조용히 연 것이 안 되면 이 PC에 남는 것이 없다. 결과가 달라질 때 한 줄 */
    const note = (outcome: string): void => {
      if (quiet && outcome !== failedAs) log.record({ server: target.server, requester: 'app', risk: 'read', label: '관리자 권한으로 컨테이너 읽기', command: outcome, result: 'refused', ms: Math.round(performance.now() - began) })
      failedAs = outcome
    }
    let opened: Pipe<WordPipe>
    try {
      opened = await admin.pipe(server, connection, tool.pipe(places, pipeLimits), createWordPipe, { ...how, quiet, wanted, judge: true })
    } catch (error) {
      if (wanted() && !gone) note(error instanceof SudoError ? error.kind : 'failed')
      throw error
    }
    const got = await greet(opened.value)
    // 여는 사이에 이 reader를 닫았으면 남기지 않는다
    if (stop.signal.aborted) {
      opened.close('그만둠')
      return failed('lost')
    }
    if (got.state === 'ok') {
      held = opened
      opened.loud()
      failedAs = undefined
      rest.rootWorked()
      return got
    }
    note(got.state === 'failed' ? got.why : got.state)
    rest.rootFailed(got)
    // 답을 받았으면 서버가 먼저 닫았어도 그 까닭으로 적는다
    opened.close(got.state === 'failed' && got.why === 'lost' && opened.dropped() ? '서버에서 닫힘' : '읽을 수 없음')
    return got
  }

  async function greet(words: WordPipe): Promise<Found | Problem> {
    const answer = await words.greeting(wait.probeMs)
    if (!answer.ok) {
      if (answer.why === 'timeout') rest.slow()
      return failed(answer.why)
    }
    const probe = read(answer.text)
    return 'state' in probe ? probe : judge(probe, true)
  }

  const needsPassword = (): DockerUnavailable => ({ state: 'denied', sudo: 'password' })

  /** 쉬게 하고 그 결과를 돌려준다 */
  const restAfter = <T extends Problem>(problem: T): T => (rest.rootFailed(problem), problem)

  /** 통로를 띄우지 못했다. 우리가 그만둔 것(잠금, 닫기)과 연결이 끊긴 것은 쉬지 않는다 */
  async function broke(error: unknown): Promise<Problem> {
    // 채널이 닫힌 것이 연결이 끊긴 알림보다 먼저 올 수 있다
    await new Promise((resolve) => setImmediate(resolve))
    if (stop.signal.aborted || gone) return failed('lost')
    const how = error instanceof SudoError ? error : undefined
    // 그사이 잠갔거나, sudo가 이제는 묻는 것이다(admin이 알아 둬서 다시 띄우지 않는다)
    if (how?.kind === 'need-password') return needsPassword()
    // 틀린 비밀번호. 또는 알아볼 때와 달리 띄우는 것은 거절하는 sudo
    if (how?.kind === 'wrong') return restAfter(needsPassword())
    // 비밀번호는 지우지 않는다(파일 저장은 됐던 것일 수 있다). 컨테이너만 사용자가 누를 때까지 보내지 않는다
    if (how?.sent) {
      rest.passwordFailed()
      return needsPassword()
    }
    return restAfter(failed())
  }

  /** 비밀번호를 묻지 않고 root로 할 수 있는지. 아니면 그 까닭 */
  async function barred(): Promise<Problem | undefined> {
    if (rest.passwordHeldBack()) return needsPassword()
    const blocked = rest.rootBlocked()
    if (blocked) return blocked
    // 연결마다 한 번 본다. 앞의 연결에서 본 것으로 시작하지 않는다
    const able = await admin.probe(server, connection).catch(() => undefined)
    if (stop.signal.aborted) return failed('lost')
    if (!able) return broke(undefined)
    if (able.uid === 0 || able.sudo === 'none') return { state: 'denied', sudo: 'none' }
    if (able.sudo === 'password' && !admin.hasPassword(server)) return { state: 'denied', sudo: 'password' }
    return undefined
  }

  /** root로 글 하나를 띄울 차례를 기다린다(로그와 환경변수가 같이 쓴다). 그만뒀으면 곧 false. waiting은 얼마나 기다리는지 */
  async function turnToOpen(alive: () => boolean, waiting?: (ms: number) => void): Promise<boolean> {
    let told = false
    while (alive()) {
      const wait = rest.rootOpen()
      if (wait === 0) return true
      if (!told) waiting?.(wait)
      told = true
      await delay(Math.min(wait, containerRootTurnCheckMs), undefined, { signal: stop.signal }).catch(() => {})
    }
    return false
  }

  /** 비밀번호를 묻지 않고 할 수 있으면 통로를 연다 */
  async function elevate(): Promise<Found | Problem> {
    const no = await barred()
    if (no) return no
    if (rest.cut()) return failed('resting')
    try {
      return await openPipe({ passive: true })
    } catch (error) {
      return broke(error)
    }
  }

  /** 일반 권한에서 거절됐고, root로 읽어도 같은 데몬이다 */
  const refused = (probe: Probe, judged: Found | Problem): boolean => judged.state === 'denied' && !probe.root && probe.why === 'denied' && systemSocket(probe.host!)

  async function look(): Promise<Found | Problem> {
    const probe = await ask()
    if ('state' in probe) return probe
    const judged = judge(probe, false)
    return refused(probe, judged) ? elevate() : judged
  }

  /** 되는 것만 기억한다. 안 되는 것은 다음에 다시 본다 */
  function detect(): Promise<Found | Problem> {
    if (found) return Promise.resolve(found)
    detecting ??= look()
      .then((got) => {
        if (got.state === 'ok') found = got
        return got
      })
      .finally(() => (detecting = undefined))
    return detecting
  }

  /** 읽다가 안 되면 잊고 까닭을 다시 알아본다 */
  async function why(problem: 'gone' | 'slow' | 'untrusted' | 'failed'): Promise<Problem> {
    if (problem === 'slow') {
      rest.slow()
      return failed('timeout')
    }
    if (problem === 'failed') return failed()
    found = undefined
    release('다시 알아봄')
    if (problem === 'untrusted') return { state: 'denied', sudo: 'none' }
    const again = await detect()
    return again.state === 'ok' ? failed() : again
  }

  /** 같은 읽기가 도는 동안 부르면 그 답을 같이 받는다 */
  function once<T>(job: () => Promise<T>): () => Promise<T> {
    let running: Promise<T> | undefined
    return () => (running ??= job().finally(() => (running = undefined)))
  }

  /** 닫힌 통로(잠금, 시간, 끝난 글)는 다시 연다. 같이 부르면 한 번만 */
  async function pipeOf(): Promise<Pipe<WordPipe> | Problem> {
    const now = opened()
    if (now) return now
    if (held) check(held)
    held = undefined
    reopening ??= elevate().finally(() => (reopening = undefined))
    const got = await reopening
    const made = opened()
    if (made) return made
    found = undefined
    return got.state === 'ok' ? failed('lost') : got
  }

  /** 낱말 하나. 통로에 오가는 것은 명령 기록의 보내는 곳을 지나지 않아서, 실패만 여기서 적는다 */
  async function askPipe(word: Word, timeoutMs: number): Promise<string | Problem> {
    const pipe = await pipeOf()
    if ('state' in pipe) return pipe
    const began = performance.now()
    const answer = await pipe.value.ask(word, timeoutMs)
    log.record({ server: target.server, requester: 'app', risk: 'read', label: '관리자 통로로 컨테이너 읽기', command: word, result: answer.ok ? 'ok' : answer.why, ...(answer.ok && { exit: 0 }), ms: Math.round(performance.now() - began) })
    if (answer.ok) return stop.signal.aborted ? failed('lost') : answer.text
    if (answer.why === 'lost') check(pipe)
    release(answer.why === 'timeout' ? '답이 늦음' : answer.why === 'too-big' ? '답이 너무 큼' : '끊김')
    if (answer.why !== 'lost') rest.slow()
    return failed(answer.why)
  }

  const answerOf = (at: Found, word: Word, timeoutMs: number): Promise<string | Problem> =>
    at.sudo ? askPipe(word, timeoutMs) : send(tool[word](at.path, at.host, places), timeoutMs)

  return {
    list: once(async (): Promise<ContainerList> => {
      if (rest.resting()) return failed('resting')
      const at = await detect()
      if (at.state !== 'ok') return at
      const answer = await answerOf(at, 'list', wait.listMs)
      if (typeof answer !== 'string') return answer
      const listed = tool.readList(answer)
      if (!listed) return failed()
      if (listed.problem) return why(listed.problem)
      rest.fine()
      const { client, server: version, root } = at
      return { state: 'ok', client, server: version, root, containers: listed.containers, ...(listed.count > containersMax && { total: listed.count }) }
    }),

    usage: once(async (): Promise<ContainerUsages> => {
      if (rest.resting()) return failed('resting')
      const at = await detect()
      if (at.state !== 'ok') return at
      const answer = await answerOf(at, 'stats', wait.statsMs)
      if (typeof answer !== 'string') return answer
      const used = tool.readStats(answer)
      if (!used) return failed()
      if (used.problem) return why(used.problem)
      return { state: 'ok', usage: used.usage }
    }),

    /**
     * 컨테이너 하나의 로그를 연다. id는 부른 쪽이 목록에 있는 것인지 본 것. 되면 state가 'ok'이고 글은 sink로 온다.
     * root로 읽는 서버에서는 목록의 통로와 따로 글 하나를 띄운다
     */
    async logs(request: LogScriptRequest, sink: LogSink, wanted: () => boolean = () => true): Promise<LogChannel | Problem> {
      const at = await detect()
      if (at.state !== 'ok') return at
      const script = tool.logs(at.path, at.host, places, request, logLimits)
      let channel: ClientChannel | undefined
      let mine = false
      /** reader를 버릴 때(끊김, 잠금): 닫고, 받는 쪽에도 알린다 */
      const lost = (reason?: string): void => {
        close(reason)
        sink.closed()
      }
      /** 우리가 닫는다. 멈춰 둔 채로는 채널이 닫히지 않는다 */
      const shut = (end: () => void): void => {
        if (mine) return
        mine = true
        channel?.resume()
        end()
      }
      const attach = (opened: ClientChannel, first: Buffer): void => {
        channel = opened
        if (first.length) sink.data(first)
        opened
          .on('data', (data: Buffer) => !mine && sink.data(data))
          .on('error', () => {})
          .on('close', () => {
            streams.delete(lost)
            if (!mine) sink.closed(true)
          })
        opened.stderr.on('data', () => {}).on('error', () => {})
      }
      let end: (reason?: string) => void
      let close: (reason?: string) => void = () => {}
      const alive = (): boolean => !stop.signal.aborted && wanted()
      if (at.sudo) {
        const no = await barred()
        if (no) return no
        if (!(await turnToOpen(alive, sink.waiting))) return failed('lost')
        try {
          const pipe = await admin.pipe(server, connection, script(true), attach, { passive: true, wanted: alive })
          end = (reason) => pipe.close(reason)
        } catch (error) {
          return alive() ? broke(error) : failed('lost')
        }
      } else {
        const opened = await openStdinScript({ ...target, log: record }, script(false), wait.logMs)
        if (typeof opened === 'string') return failed(opened === 'refused' ? 'failed' : opened)
        attach(opened, Buffer.alloc(0))
        end = () => {
          // 입력이 닫히는 것을 보고 서버의 글이 docker를 끝낸다
          opened.end()
          opened.close()
        }
      }
      close = (reason) => {
        streams.delete(lost)
        shut(() => end(reason))
      }
      if (!alive()) {
        close('그만둠')
        return failed('lost')
      }
      streams.add(lost)
      return { state: 'ok', channel: channel!, close }
    },

    /** 컨테이너 셸을 열 때 쓸 docker와 소켓. sudo면 읽을 때와 같은 문을 지난다 */
    async shell(): Promise<ShellTarget | Problem> {
      const at = await detect()
      if (at.state !== 'ok') return at
      if (at.sudo) {
        const no = await barred()
        if (no) return no
      }
      return { state: 'ok', path: at.path, host: at.host, places, sudo: at.sudo }
    },

    /** 컨테이너 하나의 환경변수. 값은 비밀값일 수 있어 부른 쪽이 기록하지 않는다 */
    /** quiet: 명령 기록에 남기지 않는다(비밀값 보기가 한 줄로 적는다) */
    async env(id: string, wanted: () => boolean = () => true, quiet = false): Promise<({ state: 'ok' } & Pick<Env, 'env' | 'image'>) | { state: 'gone' } | Problem> {
      const at = await detect()
      if (at.state !== 'ok') return at
      const script = tool.env(at.path, at.host, places, id)
      let stdout: string | Problem
      if (at.sudo) {
        const no = await barred()
        if (no) return no
        if (!(await turnToOpen(() => !stop.signal.aborted && wanted()))) return failed('lost')
        try {
          const ran = await admin.script(server, connection, script, { signal: stop.signal, timeoutMs: wait.listMs }, { quiet, maxBytes: containerEnvMaxBytes })
          stdout = !ran.ok ? failed(ran.code === 'timeout' ? 'timeout' : ran.code === 'too-big' ? 'too-big' : ran.code === 'refused' ? 'failed' : 'lost') : ran.exit === 0 ? ran.stdout : failed()
        } catch (error) {
          return broke(error)
        }
      } else stdout = await send(script, wait.listMs, { log: quiet ? { record: () => {} } : record, maxBytes: containerEnvMaxBytes })
      if (stop.signal.aborted) return failed('lost')
      if (typeof stdout !== 'string') return stdout
      const read = tool.readEnv(stdout)
      if (!read) return failed()
      if (read.problem === 'gone') return { state: 'gone' }
      if (read.problem) return why(read.problem)
      return { state: 'ok', env: read.env, image: read.image }
    },

    /**
     * 비밀값을 보여 주기 전에 무엇을 확인할지. sudo가 비밀번호를 묻는 계정이면 그 비밀번호,
     * root 로그인·NOPASSWD·sudo 없음·묻지 않고 거절하는 sudo면 물을 것이 없어 확인 창만
     */
    async proofKind(): Promise<'password' | 'confirm'> {
      const able = await admin.probe(server, connection)
      return able.uid !== 0 && able.sudo === 'password' && !able.refused && !silentSudo ? 'password' : 'confirm'
    },

    /** 창에서 받은 비밀번호가 맞는지. 기억하지 않는다. 틀리면 SudoError */
    async prove(password: Buffer, wanted: () => boolean): Promise<'ok' | 'noask'> {
      const got = await admin.verify(server, connection, password, wanted)
      if (got === 'noask') silentSudo = true
      return got
    },

    /**
     * 컨테이너 하나를 시작·정지·재시작·삭제한다. id는 부른 쪽이 목록에 있는 것인지 본 것.
     * 사용자가 시작시킨 일이라 reader를 버려도(잠금, 탭 이동) 그만두지 않는다
     */
    async change(request: ChangeRequest): Promise<ChangeResult> {
      const at = await detect()
      if (at.state !== 'ok') return at.state === 'denied' && at.sudo === 'password' ? { state: 'password' } : { state: 'failed' }
      const script = tool.change(at.path, at.host, places, request, Math.ceil(wait.changeMs / 1000))
      const own = new AbortController()
      const limits = { signal: own.signal, timeoutMs: wait.changeMs }
      const { word, label, risk } = changeOf(request.change)
      const began = performance.now()
      /** docker가 한 말은 적지 않는다 */
      const note = (result: 'ok' | 'refused' | 'lost' | 'timeout', exit?: number): void =>
        record.record({ server: target.server, requester: 'user', risk, label: `${at.sudo ? '관리자 권한으로 ' : ''}컨테이너 ${label}: ${request.name}`, command: `docker ${word} ${request.id.slice(0, 12)}`, result, ...(exit !== undefined && { exit }), ms: Math.round(performance.now() - began) })
      let ran
      if (at.sudo) {
        // 읽을 때와 같은 문을 지난다(쉬는 중, 보내지 않기로 한 비밀번호, root 로그인)
        const no = await barred()
        if (no?.state === 'denied' && no.sudo === 'password') return { state: 'password' }
        if (no) {
          note('refused')
          return { state: 'failed', message: '관리자 권한을 쓸 수 없어요' }
        }
        try {
          ran = await admin.script(server, connection, script, limits, { quiet: true, maxBytes: containerOutputMaxBytes })
        } catch (error) {
          note('refused')
          // 서버에서 비밀번호를 바꿨거나 그사이 잠갔다
          if (error instanceof SudoError && (error.kind === 'wrong' || error.kind === 'need-password')) return { state: 'password' }
          return gone ? { state: 'unknown' } : { state: 'failed', message: '관리자 권한을 쓸 수 없어요' }
        }
      } else ran = await runScript({ ...target, log: { record: () => {} } }, script, { ...limits, maxBytes: containerOutputMaxBytes })
      if (!ran.ok) {
        // 'refused'만 서버에서 돌지 않은 것이 확실하다
        note(ran.code === 'refused' ? 'refused' : ran.code === 'timeout' ? 'timeout' : 'lost')
        return ran.code === 'refused' ? { state: 'failed' } : { state: 'unknown' }
      }
      const got = tool.readChange(ran.stdout)
      // 124·143은 서버에서 시간을 넘겨 끝낸 것
      if (!got || got.code === 124 || got.code === 143) {
        note(gone ? 'lost' : 'timeout')
        return { state: 'unknown' }
      }
      if (got.untrusted) {
        note('refused')
        return { state: 'failed', message: '이 서버의 docker는 관리자 권한으로 부를 수 없어요' }
      }
      note('ok', got.code)
      return got.code === 0 ? { state: 'done' } : { state: 'failed', message: saidOf(got.said) }
    },

    /** 서버의 이미지. 목록과 같은 권한으로. 읽지 못하면 undefined */
    async images(): Promise<Images | undefined> {
      const answer = await asUser((at) => tool.images(at.path, at.host, places))
      const read = typeof answer === 'string' ? tool.readImages(answer) : undefined
      return read && !read.problem ? read : undefined
    },

    /** 그 이미지들의 라벨에 compose 경로가 있는지. 읽지 못하면 undefined */
    async imageLabels(images: readonly string[]): Promise<Map<string, boolean> | undefined> {
      const answer = await asUser((at) => tool.imageLabels(at.path, at.host, places, images), true)
      return typeof answer === 'string' ? tool.readImageLabels(answer) : undefined
    },

    /** 지우기 전에 다시 띄울 때 채울 것을 읽는다. 못 읽으면 undefined */
    async revival(id: string): Promise<Revival | undefined> {
      // 지우기를 기다리게 하는 것이라 짧게
      const answer = await asUser((at) => tool.revival(at.path, at.host, places, id), false, wait.revivalMs)
      return typeof answer === 'string' ? tool.readRevival(answer) : undefined
    },

    /** 칸을 열 때의 확인. 목록과 같은 권한으로 */
    async runLook(look: RunLook): Promise<Looked | ComposeProblem> {
      const answer = await asUser((at) => tool.runLook(at.path, at.host, places, look))
      if (typeof answer !== 'string') return answer
      return tool.readLook(answer) ?? { state: 'failed' }
    },

    /**
     * 컨테이너를 만들고 시작한다. env는 표준 입력으로만 간다. 명령의 글과 docker의 말은 기록하지 않는다(line은 값이 없는 한 줄).
     * 사용자가 시작시킨 일이라 reader를 버려도 그만두지 않는다
     */
    async create(run: RunCreate, env: Buffer, line: string): Promise<RunResult & { startedAt?: string }> {
      const at = await detect()
      if (at.state !== 'ok') return at.state === 'denied' && at.sudo === 'password' ? { state: 'password' } : { state: 'failed' }
      const limits = { signal: new AbortController().signal, timeoutMs: wait.runMs, input: env }
      // 서버의 docker가 먼저 끝나 끝난 자리를 말하게 조금 짧게
      const script = tool.create(at.path, at.host, places, run, at.sudo, Math.max(1, Math.ceil(wait.runMs / 1000) - 10))
      const began = performance.now()
      const note = (result: 'ok' | 'refused' | 'lost' | 'timeout', exit?: number): void =>
        record.record({ server: target.server, requester: 'user', risk: 'change', label: `${at.sudo ? '관리자 권한으로 ' : ''}컨테이너 띄우기: ${run.spec.name}`, command: line, result, ...(exit !== undefined && { exit }), ms: Math.round(performance.now() - began) })
      let ran
      if (at.sudo) {
        const no = await barred()
        if (no?.state === 'denied' && no.sudo === 'password') return { state: 'password' }
        if (no) {
          note('refused')
          return { state: 'failed', message: '관리자 권한을 쓸 수 없어요' }
        }
        try {
          ran = await admin.script(server, connection, script, limits, { quiet: true, maxBytes: containerOutputMaxBytes })
        } catch (error) {
          note('refused')
          if (error instanceof SudoError && (error.kind === 'wrong' || error.kind === 'need-password')) return { state: 'password' }
          return gone ? { state: 'unknown' } : { state: 'failed', message: '관리자 권한을 쓸 수 없어요' }
        }
      } else ran = await runScript({ ...target, log: { record: () => {} } }, script, { ...limits, maxBytes: containerOutputMaxBytes })
      if (!ran.ok) {
        note(ran.code === 'refused' ? 'refused' : ran.code === 'timeout' ? 'timeout' : 'lost')
        return ran.code === 'refused' ? { state: 'failed' } : { state: 'unknown' }
      }
      const got = tool.readCreated(ran.stdout)
      if (!got || ('failed' in got && (got.code === 124 || got.code === 143))) {
        note(gone ? 'lost' : 'timeout')
        return { state: 'unknown' }
      }
      if ('untrusted' in got) {
        note('refused')
        return { state: 'failed', message: '이 서버의 docker는 관리자 권한으로 부를 수 없어요' }
      }
      if ('id' in got) {
        note('ok', 0)
        return { state: 'done', id: got.id, ...(got.startedAt !== undefined && { startedAt: got.startedAt }) }
      }
      note('ok', got.code)
      // docker의 말에 값이 섞여 있어도 보이지 않게
      let said = got.said.join('\n')
      for (const value of env.toString('utf8').split('\n').map((row) => row.slice(row.indexOf('=') + 1))) if (value.length >= 3) said = said.replaceAll(value, '…')
      // 64자 번호는 알아볼 수 없다
      said = said.replace(/\b[0-9a-f]{64}\b/g, '…')
      if (got.failed === 'restarted') return { state: 'failed', message: RESTARTED, restarted: true }
      if (got.failed === 'replace') return { state: 'failed', message: said.trim() ? (saidOf(said.split('\n')) ?? '꺼진 컨테이너를 지우지 못했어요') : '켜져 있어서 지우지 않았어요. 컨테이너 목록에서 정지한 뒤 다시 눌러 주세요' }
      const known = runTrouble(said, run.spec)
      const why = known ? known.words : saidOf(said.split('\n'))
      const message = [why, got.left && `만들다 만 컨테이너 ${run.spec.name}이(가) 남았어요`].filter(Boolean).join('\n')
      return { state: 'failed', ...(message && { message }), ...(known?.field && { errors: { [known.field]: known.words } }), ...(known?.imageMissing && { imageMissing: true }) }
    },

    /** compose 파일을 찾는 글. 늘 로그인한 계정의 권한으로(관리자 통로로 보내지 않는다) */
    async find(script: Script): Promise<string | undefined> {
      const answer = await send(script, wait.findMs, { log: record })
      return typeof answer === 'string' ? answer : undefined
    },

    /** compose의 라벨을 거르지 않고 읽는다. 목록과 같은 권한으로 */
    composeRead: (project: string): Promise<string | ComposeProblem> => asUser((at) => tool.composeInspect(at.path, at.host, places, project)),

    /** compose 파일을 실행할 권한으로 확인한다 */
    composeFiles: (stack: ComposeStack): Promise<string | ComposeProblem> => asUser((at) => tool.composeFiles(at.path, at.host, places, stack)),

    /** 해시는 읽기만 하는 일이라 늘 일반 권한으로 */
    async composeHash(stack: ComposeStack): Promise<string | ComposeProblem> {
      const at = await detect()
      if (at.state !== 'ok') return composeProblem(at)
      const answer = await send(tool.composeHash(at.path, at.host, places, stack), wait.listMs)
      return typeof answer === 'string' ? answer : { state: 'failed' }
    },

    /** 이름을 모르는 파일의 project 이름. 해시처럼 읽기만 하는 일이라 늘 일반 권한으로 */
    async composeName(stack: ComposeUnnamed): Promise<string | ComposeProblem> {
      const at = await detect()
      if (at.state !== 'ok') return composeProblem(at)
      const answer = await send(tool.composeName(at.path, at.host, places, stack), wait.listMs, { log: record })
      return typeof answer === 'string' ? answer : { state: 'failed' }
    },

    /** 그 폴더의 override 파일 */
    async composeOverride(dir: string): Promise<string | ComposeProblem> {
      const answer = await send(composeOverrideScript(places, dir), wait.listMs)
      return typeof answer === 'string' ? answer : { state: 'failed' }
    },

    /**
     * 확인한 것을 `up -d`로 돌리고 출력을 따라 읽는다. 서버에서는 따로 띄워 끝까지 가므로, reader를 버려도(잠금, 탭 이동)
     * 그만두지 않는다. 시작하면 done: 종료 코드나 까닭 낱말. 끝을 못 보면 undefined
     */
    async composeUp(request: ComposeUpRequest, output: (chunk: Buffer) => void, timeoutMs = request.options?.build ? wait.buildMs : wait.composeMs): Promise<ComposeRunning | ComposeProblem> {
      const at = await detect()
      if (at.state !== 'ok') return composeProblem(at)
      const up = tool.composeUp(at.path, at.host, places, { ...request, root: at.sudo })
      const label = `${at.sudo ? '관리자 권한으로 ' : ''}compose ${request.stack.owned ? '띄우기' : '재배포'}: ${request.stack.project}`
      return startFollowed(at.sudo, up, output, timeoutMs, { risk: 'danger', label, command: commandOf(request.stack, request.options) })
    },

    /** 이미지를 받는다. compose처럼 서버에서 끝까지 */
    async pull(image: string, output: (chunk: Buffer) => void, timeoutMs = wait.composeMs): Promise<ComposeRunning | ComposeProblem> {
      const at = await detect()
      if (at.state !== 'ok') return composeProblem(at)
      const pulled = tool.pull(at.path, at.host, places, image, at.sudo)
      return startFollowed(at.sudo, pulled, output, timeoutMs, { risk: 'change', label: `${at.sudo ? '관리자 권한으로 ' : ''}이미지 받기: ${image}`, command: `docker pull ${image}` })
    },

    /** 끊긴 일에 다시 붙는다. root로 돈 것은 비밀번호를 기억하고 있을 때만. passive는 저절로 하는 것 */
    async attach(place: Place, output: (chunk: Buffer) => void, passive: boolean, timeoutMs = wait.composeMs): Promise<ComposeRunning | ComposeProblem> {
      const again = tool.reattach(places, place.dir, place.root)
      let follow: ComposeFollow | undefined
      const attach = (channel: ClientChannel, first: Buffer): ComposeFollow => (follow = followCompose(channel, first, again.mark, output, timeoutMs))
      try {
        if (place.root) {
          const no = await barred()
          if (no) return composeProblem(no)
          await admin.follow(server, connection, again.script, attach, () => true, passive)
        } else {
          const opened = await openStdinScript({ ...target, log: { record: () => {} } }, again.script, wait.logMs)
          if (typeof opened === 'string') return { state: 'failed' }
          attach(opened, Buffer.alloc(0))
        }
      } catch (error) {
        return error instanceof SudoError && (error.kind === 'wrong' || error.kind === 'need-password') ? { state: 'password' } : { state: 'failed' }
      }
      const began = performance.now()
      const done = follow!.done.then((end) => {
        // 끝을 본 것만. 또 끊긴 것은 다시 붙을 때 본다
        if (place.what && end && 'code' in end) record.record({ server: target.server, requester: 'user', ...place.what, label: `${place.what.label} (이어 봄)`, result: 'ok', exit: end.code, ms: Math.round(performance.now() - began) })
        return end
      })
      return { state: 'started', done, place: () => place }
    },

    /**
     * 창에서 받은 비밀번호로 통로를 연다. 일반 권한으로 되면 비밀번호를 쓰지 않는다. 시작하지 못하면 SudoError.
     * password는 부른 쪽이 지운다. 되면 state가 'ok'
     */
    async unlock(password: Buffer, wanted: () => boolean): Promise<{ state: 'ok' } | Problem> {
      await detecting?.catch(() => {})
      const probe = await ask()
      if ('state' in probe) return probe
      const judged = judge(probe, false)
      const got = refused(probe, judged) ? await openPipe({ password, wanted }) : judged
      if (got.state === 'ok') found = got
      return got
    },

    /** 보는 사람이 없다. 통로만 닫는다(다음에 읽을 때 다시 연다) */
    release,

    /** 연결을 버릴 때. 도는 읽기를 그만둔다 */
    close(reason?: string): void {
      stop.abort()
      for (const lost of [...streams]) lost(reason)
      release(reason)
    }
  }
}

export type ContainerReader = ReturnType<typeof createContainerReader>

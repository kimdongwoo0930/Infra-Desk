// 연결 하나의 컨테이너를 읽는다. 처음에 docker가 어떤지 알아보고(되면 기억), 목록과 사용량을 따로 읽는다.
// 일반 권한으로 하고, 권한이 없으면 열린 포트의 이름과 같은 규칙이다: 묻지 않는 sudo면 그것으로,
// 비밀번호가 필요하면 그렇다고만 알린다(묻지도 보내지도 않는다). 읽는 간격은 부르는 쪽이 정한다. Electron을 가져오지 않는다
import type { ContainerList, ContainersFailure, ContainerUsages, DockerUnavailable } from '../../shared/models/containers'
import type { Server } from '../../shared/models/server'
import type { DockerPlaces } from '../commands/containers/places'
import { runScript, type Script } from '../commands/run'
import { containerListTimeoutMs, containerOutputMaxBytes, containerProbeTimeoutMs, containersMax, containerStatsTimeoutMs } from '../config/containers'
import type { Recorder } from '../log/record'
import type { Admin } from '../ssh/admin/admin'
import { SudoError } from '../ssh/admin/sudo'
import type { VerifiedConnection } from '../ssh/connection/client'
import { docker } from './docker/tool'
import { createRest, type Rest } from './rest'
import type { ContainerTool, Probe } from './tool'

export interface ContainerReaderOptions {
  server: Server
  connection: VerifiedConnection
  /** 기본값이 없다. 앱은 dockerPlaces(), 시험은 늘 가짜의 자리를 준다 */
  places: DockerPlaces
  admin: Pick<Admin, 'script' | 'probe' | 'known'>
  /** failuresOnly로 감싼 것을 준다. 관리자 권한을 처음 쓰는 것은 admin이 따로 적는다 */
  log: Recorder
  /** 서버마다 하나. 다시 붙을 때 같은 것을 준다 */
  rest?: Rest
  tool?: ContainerTool
  /** 시험만 작은 값 */
  timeouts?: Partial<typeof TIMEOUTS>
}

const TIMEOUTS = { probeMs: containerProbeTimeoutMs, listMs: containerListTimeoutMs, statsMs: containerStatsTimeoutMs }

interface Found {
  state: 'ok'
  path: string
  host: string
  /** sudo로 돌린다(로그인이 root인 것은 아니다) */
  sudo: boolean
  root: boolean
  client: string
  server: string
}

type Problem = DockerUnavailable | ContainersFailure

const failed = (why: ContainersFailure['why'] = 'failed'): ContainersFailure => ({ state: 'failed', why })

export function createContainerReader({ server, connection, places, admin, log, rest = createRest(), tool = docker, timeouts }: ContainerReaderOptions) {
  // 빠뜨리고 켜면 이 컴퓨터의 docker를 찾는 일이 생긴다
  if (!places?.dirs.length || !places.system.length) throw new TypeError('docker를 찾을 곳이 필요해요')
  const stop = new AbortController()
  const wait = { ...TIMEOUTS, ...timeouts }
  const target = { connection, server: { id: server.id, name: server.name }, log }
  let found: Found | undefined
  let detecting: Promise<Found | Problem> | undefined
  /** 이 연결에서 처음 본 소켓. context가 바뀌어도 여기만 본다 */
  let pinned: string | undefined

  /** 글 하나를 보낸다. sudo는 관리자 권한으로(비밀번호는 쓰지 않는다). quiet면 성공을 적지 않는다 */
  async function send(script: Script, timeoutMs: number, sudo: boolean, quiet = true): Promise<string | Problem> {
    const limits = { signal: stop.signal, timeoutMs }
    let result
    try {
      result = sudo
        ? await admin.script(server, connection, script, limits, { passive: true, remembered: false, maxBytes: containerOutputMaxBytes, ...(quiet && { log }) })
        : await runScript(target, script, { ...limits, maxBytes: containerOutputMaxBytes })
    } catch (error) {
      if (error instanceof SudoError && (error.kind === 'need-password' || error.kind === 'wrong')) return { state: 'denied', sudo: 'password' }
      return failed(stop.signal.aborted ? 'lost' : 'failed')
    }
    if (stop.signal.aborted) return failed('lost')
    // 관리자 권한의 것은 끝을 모르고 끝난 것(exit null)이 시간을 넘긴 것이다
    if ((!result.ok && result.code === 'timeout') || (result.ok && sudo && result.exit === null)) {
      rest.slow()
      return failed('timeout')
    }
    if (!result.ok) return failed(result.code === 'lost' || result.code === 'cancelled' ? 'lost' : result.code === 'too-big' ? 'too-big' : 'failed')
    return result.exit === 0 ? result.stdout : failed()
  }

  async function ask(sudo: boolean): Promise<Probe | Problem> {
    // 관리자 권한을 쓴 것은 연결마다 처음 한 번은 적는다
    const answer = await send(tool.probe(places, pinned), wait.probeMs, sudo, false)
    if (typeof answer !== 'string') return answer
    const probe = tool.readProbe(answer)
    if (!probe) return failed()
    if (probe.why !== 'slow') return probe
    rest.slow()
    return failed('timeout')
  }

  function judge(probe: Probe, sudo: boolean): Found | Problem {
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

  async function elevate(): Promise<Found | Problem> {
    const able = admin.known(server) ?? (await admin.probe(server, connection).catch(() => undefined))
    if (!able) return failed()
    if (able.uid === 0 || able.sudo === 'none') return { state: 'denied', sudo: 'none' }
    if (able.sudo === 'password') return { state: 'denied', sudo: 'password' }
    const probe = await ask(true)
    return 'state' in probe ? probe : judge(probe, true)
  }

  async function look(): Promise<Found | Problem> {
    const probe = await ask(false)
    if ('state' in probe) return probe
    const judged = judge(probe, false)
    const refused = judged.state === 'denied' && !probe.root && probe.why === 'denied' && systemSocket(probe.host!)
    return refused ? elevate() : judged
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
    if (problem === 'untrusted') return { state: 'denied', sudo: 'none' }
    const again = await detect()
    return again.state === 'ok' ? failed() : again
  }

  /** 같은 읽기가 도는 동안 부르면 그 답을 같이 받는다 */
  function once<T>(job: () => Promise<T>): () => Promise<T> {
    let running: Promise<T> | undefined
    return () => (running ??= job().finally(() => (running = undefined)))
  }

  return {
    list: once(async (): Promise<ContainerList> => {
      if (rest.resting()) return failed('resting')
      const at = await detect()
      if (at.state !== 'ok') return at
      const answer = await send(tool.list(at.path, at.host, places), wait.listMs, at.sudo)
      if (typeof answer !== 'string') {
        if (answer.state === 'denied') found = undefined
        return answer
      }
      const listed = tool.readList(answer)
      if (!listed) return failed()
      if (listed.problem) return why(listed.problem)
      rest.fine()
      const { client, server: version, root } = at
      return { state: 'ok', client, server: version, root, containers: listed.containers, ...(listed.count > containersMax && { capped: true as const }) }
    }),

    usage: once(async (): Promise<ContainerUsages> => {
      if (rest.resting()) return failed('resting')
      const at = await detect()
      if (at.state !== 'ok') return at
      const answer = await send(tool.stats(at.path, at.host, places), wait.statsMs, at.sudo)
      if (typeof answer !== 'string') {
        if (answer.state === 'denied') found = undefined
        return answer
      }
      const used = tool.readStats(answer)
      if (!used) return failed()
      if (used.problem) return why(used.problem)
      return { state: 'ok', usage: used.usage }
    }),

    /** 연결을 버릴 때. 도는 읽기를 그만둔다 */
    close: (): void => stop.abort()
  }
}

export type ContainerReader = ReturnType<typeof createContainerReader>

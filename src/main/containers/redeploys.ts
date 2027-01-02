// compose 재배포 하나하나. 누를 때 라벨을 다시 읽어 확인하고(check), 확인한 그대로를 돌리고(start), 결과를 닫을
// 때까지 갖는다. project마다 한 번에 하나. 탭 이동, 잠금, 창 새로 고침으로 그만두지 않는다. Electron을 가져오지 않는다
import { sameServerKey } from '../ssh/files/bound'
import type { ComposeChanges, ComposeCheck, ComposeRefusal, ComposeRun, ComposeService, ComposeStarted, Resumed } from '../../shared/models/containers'
import { NO_OPTIONS, withOptions, type UpOptions } from '../../shared/rules/upOptions'
import { BASE_NAMES, OVERRIDE_NAMES } from '../../shared/rules/composeNames'
import { composeTargets, PROJECT, type ComposeStack } from '../commands/containers/common/compose'
import { containerComposeBuildTimeoutMs, containerComposePlanMs, containerStartRecheckMs } from '../config/containers'
import { randomUUID } from 'node:crypto'
import type { ComposeEnd } from './composeFollow'
import { collect, createDetached, realClock, type Collector, type JobClock } from './detached'
import { troubleOf } from './troubles'
import { commandOf, readChecked, readHashes, readInspect, readNamed, readOverride, servicesOf, type ComposeContainer } from './composePlan'
import type { ContainerReader } from './reader'
import type { Container } from '../../shared/models/containers'
import { dirOf, type ReviveEntry } from './reviveList'
import type { ContainersWatch } from './watch'

export interface RedeploysOptions {
  watch: () => Pick<ContainersWatch, 'compose' | 'serverKey' | 'busyIn' | 'mark' | 'view' | 'reread'> | undefined
  changed: (serverId: string, run: ComposeRun) => void
  clock?: JobClock
}

interface Planned {
  stack: ComposeStack
  home: string
  expected?: string
  services: ComposeService[]
  builds: readonly string[]
  canPull: boolean
  /** 확인 창의 체크 */
  options?: UpOptions
  /** 확인한 그 계획의 번호. 시작할 때 같아야 한다 */
  ticket: string
  /** 확인한 때의 서버(주소, 계정, 호스트 키)와 때 */
  server: string
  at: number
}

/** 같은 권한으로 다시 읽으면 확인한 그대로인데 실행할 때만 달랐다: 파일이 아니라 권한에 따라 읽히는 것이 다르다 */
const ROOT_DIFFERS = '관리자 권한으로 읽으면 내용이 달라서 실행하지 않았어요. 서버에서 직접 실행해 주세요'

/** 낱말 뒤에는 자리의 번호가 올 수 있다. fresh는 띄우기 */
const stopped = (word: string, fresh: boolean): string => {
  const [key = ''] = word.split(' ')
  if (key === 'busy' && fresh) return '이 서버에서 아직 띄우고 있어요'
  return Object.hasOwn(STOPPED, key) ? STOPPED[key]! : '실행하지 못했어요'
}

/** 실행 직전에 글이 멈춘 까닭 */
const STOPPED: Record<string, string> = {
  busy: '이 서버에서 아직 재배포하고 있어요',
  changed: '그사이 파일이 바뀌었어요. 다시 확인해 주세요',
  emptied: '그사이 컨테이너가 모두 없어졌어요. 다시 확인해 주세요',
  notfile: 'compose 파일을 찾지 못했어요',
  unsafe: 'compose 파일을 남이 바꿀 수 있는 자리라 실행하지 않았어요',
  owner: '다른 계정의 파일이라 실행하지 않았어요',
  taken: '그사이 같은 이름의 스택이 생겨서 실행하지 않았어요',
  lookup: '같은 이름의 스택이 있는지 확인하지 못해서 실행하지 않았어요',
  nocompose: '이 서버에는 compose v2가 없어요',
  untrusted: '이 서버의 docker는 관리자 권한으로 부를 수 없어요',
  notemp: '서버에 임시 파일을 만들지 못했어요'
}

/** 파일 트리에서 고른 파일. 목록에 없던 것이면 override를 찾아 붙인다 */
export interface ComposeFileTarget extends ReviveEntry {
  /** 바로 가기가 아닌 것만 */
  plain?: true
}

const REMADE: readonly ComposeService['action'][] = ['config', 'image', 'create', 'start', 'newer']

type Before = Map<string, Map<string, { image?: string; running: boolean }>>

/** 그 스택의 서비스마다 컨테이너 번호와 이미지 번호 */
function byService(containers: readonly Container[], project: string): Before {
  const out: Before = new Map()
  for (const c of containers) {
    if (c.compose?.project !== project || c.compose.oneoff) continue
    const mine = out.get(c.compose.service) ?? new Map()
    out.set(c.compose.service, mine.set(c.id, { image: c.imageId, running: c.state === 'running' }))
  }
  return out
}

/** 시작할 때와 끝난 뒤를 견준다. docker의 출력은 읽지 않는다 */
export function changesOf(before: Before, after: Before): ComposeChanges {
  const changes: ComposeChanges = { remade: [], created: [], started: [] }
  for (const [service, now] of after) {
    const was = before.get(service)
    if (!was) changes.created.push(service)
    else if ([...was].some(([id, one]) => now.get(id)?.image !== one.image || !now.has(id))) changes.remade.push(service)
    else if (now.size > was.size) changes.created.push(service)
    else if ([...now].some(([id, one]) => one.running && !was.get(id)!.running)) changes.started.push(service)
  }
  for (const names of Object.values(changes)) names.sort()
  return changes
}

export function createRedeploys({ watch, changed, clock = realClock }: RedeploysOptions) {
  const plans = new Map<string, Planned>()
  const runs = new Map<string, ComposeRun>()
  /** 결과의 첫 compose 파일과 그때의 서버. [다시 켜기]의 이름을 모르는 줄이 상태를 찾는다 */
  const ranFiles = new Map<string, { file: string; server: string }>()
  const keyOf = (id: string, project: string): string => `${id}\n${project}`
  const running = (key: string): boolean => runs.get(key)?.status === 'running'
  /** 시작하는 중(답을 기다리는 사이의 두 번 누르기) */
  const starting = new Set<string>()

  const detached = createDetached({ watch, clock })

  const refused = (why: ComposeRefusal, where?: { file: string; folder?: true }): ComposeCheck => ({ state: 'refused', why, ...where })

  /** 서버의 글이 아니라 우리가 보낸 목록에서 */
  function whereOf(stack: ComposeStack, { at, depth }: { at?: number; depth?: number }): { file: string; folder?: true } | undefined {
    const targets = composeTargets(stack)
    const target = at === undefined ? undefined : targets[at]
    if (target === undefined) return undefined
    if (depth !== undefined) return { file: `/${target.split('/').filter((part) => part && part !== '.').slice(0, depth).join('/')}`, folder: true }
    // 끝에서 두 번째가 작업 폴더다
    return { file: target, ...(at === targets.length - 2 && { folder: true as const }) }
  }

  /** 재배포와 띄우기가 같이 쓰는 뒷부분: 파일을 확인하고 해시를 구해 계획을 만든다 */
  async function planOf(id: string, reader: ContainerReader, server: string, stack: ComposeStack, containers: readonly ComposeContainer[]): Promise<ComposeCheck> {
    const files = await reader.composeFiles(stack)
    if (typeof files !== 'string') return files
    const checked = readChecked(files)
    if (checked !== 'ok') return checked === 'failed' ? { state: 'failed' } : refused(checked.refused, whereOf(stack, checked))
    const answer = await reader.composeHash(stack)
    if (typeof answer !== 'string') return answer
    const hashed = readHashes(answer)
    if (!hashed) return { state: 'failed' }
    if (hashed.refused) return refused(hashed.refused, whereOf(stack, hashed))
    const { project, owned } = stack
    const services = servicesOf(containers, hashed.lines)
    const ticket = randomUUID()
    const builds = hashed.builds ?? []
    plans.set(keyOf(id, project), { stack, home: hashed.home, services, builds, canPull: Boolean(hashed.canPull), ticket, server, at: clock.mono(), ...(hashed.lines && { expected: hashed.lines.join('\n') }) })
    // 다시 만들거나 새로 만드는 것이 없으면 처음에도 비어 있던 것이다
    const empty = hashed.unset && services.some((s) => s.action === 'config' || s.action === 'create') ? hashed.unset : undefined
    return { state: 'ok', plan: { project, ticket, command: commandOf(stack), services, ...(builds.length && { builds }), ...(hashed.canPull && { canPull: true as const }), ...(owned && { fresh: true as const }), ...(!hashed.lines && { blind: hashed.unreadable ? ('unreadable' as const) : ('failed' as const) }), ...(empty && { unset: empty, ...(hashed.unsetMore && { unsetMore: true as const }) }) } }
  }

  async function check(id: string, project: string): Promise<ComposeCheck> {
    const key = keyOf(id, project)
    if (!PROJECT.test(project)) return refused('path')
    if (running(key) || starting.has(key)) return { state: 'busy' }
    plans.delete(key)
    const reader = watch()?.compose(id)
    const server = watch()?.serverKey(id)
    if (!reader || server === undefined) return { state: 'failed' }
    const labels = await reader.composeRead(project)
    if (typeof labels !== 'string') return labels
    const inspected = readInspect(labels, project)
    if ('refused' in inspected) return refused(inspected.refused)
    if ('problem' in inspected) return { state: 'failed' }
    return planOf(id, reader, server, inspected.stack, inspected.containers)
  }

  /**
   * 파일로 띄운다. 그 project의 컨테이너가 없으면 새로 띄우는 계획, 같은 파일로 만든 것이 있으면 재배포의 계획,
   * 다른 파일의 것이 있으면 거절한다(남의 스택의 컨테이너를 바꾸게 된다)
   */
  async function checkFile(id: string, target: ComposeFileTarget): Promise<ComposeCheck> {
    const reader = watch()?.compose(id)
    const server = watch()?.serverKey(id)
    if (!reader || server === undefined) return { state: 'failed' }
    const { workingDir, envFiles, plain } = target
    let { files } = target
    const path = files[0]!
    // 목록에 없던 파일: docker가 같이 읽는 override를 붙인다
    if (target.project === undefined && files.length === 1 && BASE_NAMES.includes(path.slice(path.lastIndexOf('/') + 1))) {
      const answer = await reader.composeOverride(dirOf(path))
      if (typeof answer !== 'string') return answer
      const name = readOverride(answer)
      if (name !== undefined && OVERRIDE_NAMES.includes(name)) files = [path, `${dirOf(path)}/${name}`]
    }
    const base = { workingDir, files, envFiles, owned: true as const, ...(plain && { plain }) }
    let project = target.project
    if (project === undefined) {
      const answer = await reader.composeName(base)
      if (typeof answer !== 'string') return answer
      const named = readNamed(answer)
      if (named === 'failed') return { state: 'failed' }
      if (!('name' in named)) return refused(named.refused, whereOf({ ...base, project: '' }, named))
      project = named.name
    }
    const key = keyOf(id, project)
    if (!PROJECT.test(project)) return refused('noname')
    if (running(key) || starting.has(key)) return { state: 'busy' }
    plans.delete(key)
    const labels = await reader.composeRead(project)
    if (typeof labels !== 'string') return labels
    const inspected = readInspect(labels, project)
    if ('problem' in inspected) return { state: 'failed' }
    if ('stack' in inspected) return inspected.stack.files[0] === path ? check(id, project) : refused('taken')
    // 'gone'은 서비스의 컨테이너가 없는 것. 그 밖의 것은 있는데 어느 파일인지 믿을 수 없다
    if (inspected.refused !== 'gone') return refused(inspected.refused === 'untrusted' || inspected.refused === 'many' || inspected.refused === 'v1' ? inspected.refused : 'taken')
    return planOf(id, reader, server, { ...base, project }, [])
  }

  /** 다른 스택의 컨테이너가 그 파일을 고칠 수 있는 폴더를 쓰고 있으면 그 이름 */
  function writableBy(id: string, project: string, path: string): string | undefined {
    const inside = (source: string): boolean => path === source || path.startsWith(`${source.replace(/\/+$/, '')}/`)
    return watch()?.view(id).containers?.find((c) => c.compose?.project !== project && c.mounts.some((m) => m.rw && m.source.startsWith('/') && inside(m.source)))?.name
  }

  /** 파일로 띄우는 확인. 남이 고칠 수 있는 폴더의 파일이면 알린다 */
  async function checkPath(id: string, target: ComposeFileTarget): Promise<ComposeCheck> {
    const got = await checkFile(id, target)
    if (got.state !== 'ok') return got
    const by = writableBy(id, got.plan.project, target.files[0]!)
    return by === undefined ? got : { state: 'ok', plan: { ...got.plan, writableBy: by } }
  }

  /** 내 계정으로 다시 읽어도 확인한 그대로인지 */
  async function unchanged(id: string, plan: Planned): Promise<boolean> {
    if (plan.expected === undefined) return false
    const answer = await watch()?.compose(id)?.composeHash(plan.stack)
    return typeof answer === 'string' && readHashes(answer)?.lines?.join('\n') === plan.expected
  }

  async function finish(id: string, key: string, plan: Planned, run: ComposeRun, end: ComposeEnd | undefined, root: boolean, began: number, push: Collector['push'], before: Before | undefined): Promise<void> {
    delete run.lost
    // 까닭을 먼저 정한다: 끝난 상태가 까닭 없이 보이지 않게
    if (end && 'word' in end) run.message = end.word === 'changed' && (await unchanged(id, plan).catch(() => false)) ? ROOT_DIFFERS : stopped(end.word, Boolean(plan.stack.owned))
    if (end && 'unseen' in end) run.unseen = end.unseen
    // 이미지를 받거나 만들다 안 된 것 중 아는 까닭
    if (end && 'code' in end && end.code !== 0) {
      const trouble = troubleOf(run.lines, root)
      if (trouble) run.message = trouble
    }
    const status = !end || 'unseen' in end ? 'unknown' : 'code' in end && end.code === 0 ? 'done' : 'failed'
    run.ms = Math.round(clock.mono() - began)
    // 끝났다고 알릴 때 무엇이 바뀌었는지도 같이
    if (status === 'done' && before && (await watch()?.reread(id).catch(() => false))) run.changes = changesOf(before, byService(watch()!.view(id).containers ?? [], run.project))
    run.status = status
    push()
    const found = watch()
    // 닫아서 지운 것이 아니면
    if (runs.get(key) !== run) return
    found?.mark(id, run.project, run.status)
    if (!found || !(await found.reread(id)) || run.status !== 'done') return
    await new Promise<void>((resolve) => void clock.after(containerStartRecheckMs, resolve))
    if (!(await found.reread(id))) return
    const remade = new Set(run.services.filter((s) => REMADE.includes(s.action) || s.action === 'unknown').map((s) => s.name))
    const exited = (found.view(id).containers ?? []).filter((c) => c.compose?.project === run.project && !c.compose.oneoff && remade.has(c.compose.service) && (c.state === 'exited' || c.state === 'dead' || c.state === 'restarting') && (c.state === 'restarting' || c.exitCode !== 0))
    if (exited.length === 0 || runs.get(key) !== run) return
    run.exited = [...new Set(exited.map((c) => c.compose!.service))]
    push()
  }

  async function start(id: string, project: string, ticket: string, asked: UpOptions = NO_OPTIONS): Promise<ComposeStarted> {
    const key = keyOf(id, project)
    const plan = plans.get(key)
    const found = watch()
    if (running(key) || starting.has(key) || found?.busyIn(id, project)) return { state: 'busy' }
    const reader = found?.compose(id)
    if (!plan || !found || !reader || plan.ticket !== ticket) return { state: 'failed' }
    // 그사이 서버가 바뀌었거나 본 지 오래면 다시 확인하게
    if (found.serverKey(id) !== plan.server || clock.mono() - plan.at > containerComposePlanMs) {
      plans.delete(key)
      return { state: 'failed' }
    }
    starting.add(key)
    const before = runs.get(key)
    // 확인 창에 보였던 것만
    const options = { pull: asked.pull && plan.canPull, build: asked.build && plan.builds.length > 0 }
    const services = withOptions(plan.services, plan.builds, options)
    // 답을 기다리는 사이에 스택의 시작·정지가 끼어들지 않게
    found.mark(id, project, 'running', services.some((s) => s.action === 'unknown') ? undefined : services.filter((s) => REMADE.includes(s.action)).map((s) => s.name))
    const run: ComposeRun = { project, ...(plan.stack.owned && { fresh: true as const }), status: 'running', startedAt: clock.now(), command: commandOf(plan.stack, options), services, lines: [], dropped: 0 }
    const tell = (): void => changed(id, { ...run, lines: [...run.lines] })
    const out = collect(run, tell, clock)
    try {
      // 무엇이 바뀌었는지 견줄 지금의 목록
      const listed = (await found.reread(id)) ? byService(found.view(id).containers ?? [], project) : undefined
      run.startedAt = clock.now()
      const began = clock.mono()
      const got = await reader.composeUp({ stack: plan.stack, home: plan.home, options, ...(plan.expected !== undefined && { expected: plan.expected }) }, out.data)
      if (got.state !== 'started') {
        found.mark(id, project, before?.status)
        return got
      }
      // 확인은 한 번 쓴다
      plans.delete(key)
      runs.set(key, run)
      ranFiles.set(key, { file: plan.stack.files[0]!, server: plan.server })
      out.push()
      detached.follow(
        key,
        {
          serverId: id,
          server: plan.server,
          into: run,
          changed: tell,
          ...(options.build && { waitMs: containerComposeBuildTimeoutMs }),
          lost(state) {
            if (state) run.lost = state
            else delete run.lost
            tell()
          },
          finish: (end, root) => void finish(id, key, plan, run, end, root, began, tell, listed).catch(() => {})
        },
        got,
        out
      )
      return { state: 'started' }
    } catch {
      found.mark(id, project, before?.status)
      return { state: 'failed' }
    } finally {
      starting.delete(key)
    }
  }

  return {
    check,
    checkFile: checkPath,
    start,
    /** 끊긴 것을 이어 본다 */
    resume: (id: string, project: string): Promise<Resumed> => detached.resume(keyOf(id, project)),
    unlocked: (id: string): void => detached.unlocked(id),
    sync: (): void => detached.sync(),
    /** 지금의 결과. 없으면 undefined */
    run(id: string, project: string): ComposeRun | undefined {
      const run = runs.get(keyOf(id, project))
      return run && { ...run, lines: [...run.lines] }
    },
    /** 그 파일로 돌리는 중이거나 닫지 않은 결과의 스택 이름 */
    projectOf(id: string, file: string): string | undefined {
      const server = watch()?.serverKey(id)
      for (const [key, run] of runs) {
        const ran = ranFiles.get(key)
        if (key === keyOf(id, run.project) && ran?.file === file && sameServerKey(ran.server, server)) return run.project
      }
      return undefined
    },
    /** [닫기]. 도는 것은 지우지 않는다 */
    dismiss(id: string, project: string): void {
      const key = keyOf(id, project)
      if (running(key) || !runs.delete(key)) return
      watch()?.mark(id, project, undefined)
    }
  }
}

export type Redeploys = ReturnType<typeof createRedeploys>

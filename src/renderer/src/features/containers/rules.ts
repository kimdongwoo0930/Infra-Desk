// 컨테이너 화면의 규칙: 스택으로 묶기, 차례, 상태 글, 포트 글, 문제만 보기, 고른 것 따라가기
import { revealed } from '../../../../shared/rules/text'
import type { ComposePlan, ComposeService, Container, ContainerPort, ContainersView, ContainerUsage, ComposeRun, ComposeStatus, ReviveFile, ReviveList, RunSpec, ImageRow, Lost } from '../../../../shared/models/containers'
import { carriesAccess, judgeContainer } from '../../../../shared/rules/containers'
import { dayMs, minuteMs } from '../../../../shared/config/time'
import { envName } from '../../../../shared/rules/runSpec'
import { duration, size } from '../../lib/format'
import { compareNames } from '../../lib/fileOrder'
import { portsShownMax } from '../../config/lists'

export interface Stack {
  /** compose 프로젝트 이름. 따로 띄운 것은 없다 */
  project?: string
  title: string
  /** compose 파일의 경로. 여럿이면 첫 번째부터 */
  files: string[]
  /** 거르거나 자른 경로가 있다 */
  inexact?: true
  /** 서비스끼리 경로가 달라 files가 비었다 */
  differs?: true
  containers: Container[]
}

export const ALONE = '따로 띄운 컨테이너'

const byName = (a: Container, b: Container): number => compareNames(a.name, b.name) || compareNames(a.id, b.id)

/** 스택은 이름 차례, 따로 띄운 것은 맨 아래. 읽는 차례와 상태에 따라 바뀌지 않는다 */
export function stacksOf(containers: readonly Container[]): Stack[] {
  const projects = new Map<string, Container[]>()
  const alone: Container[] = []
  for (const one of containers) {
    const project = one.compose?.project
    if (project === undefined) alone.push(one)
    else projects.set(project, [...(projects.get(project) ?? []), one])
  }
  const stacks: Stack[] = [...projects]
    .sort(([a], [b]) => compareNames(a, b))
    .map(([project, members]) => {
      const sorted = members.sort(byName)
      // 한 번 실행한 것의 라벨은 다를 수 있어 서비스의 것을 본다. 서비스끼리 다르면 하나를 고르지 않는다
      // (이미지의 라벨만으로 남의 스택에 낄 수 있다)
      const filed = sorted.filter((c) => c.compose!.configFiles.length > 0)
      const services = filed.filter((c) => !c.compose!.oneoff)
      const lists = (services.length > 0 ? services : filed).map((c) => c.compose!.configFiles)
      const same = new Set(lists.map((files) => JSON.stringify(files))).size === 1
      return { project, title: project, files: same ? lists[0]! : [], ...(lists.length > 0 && !same && { differs: true as const }), ...(filed.some((c) => c.compose!.inexact) && { inexact: true as const }), containers: sorted }
    })
  if (alone.length > 0) stacks.push({ title: ALONE, files: [], containers: alone.sort(byName) })
  return stacks
}

/** 홈 아래는 ~로. 홈의 자리는 계정 이름으로 안다 */
export function tilde(path: string, user: string): string {
  const homes = user === 'root' ? ['/root'] : [`/home/${user}`, `/Users/${user}`]
  const home = homes.find((one) => path.startsWith(`${one}/`))
  return home ? `~${path.slice(home.length)}` : path
}

export const isProblem = (c: Container): boolean => judgeContainer(c).kind === 'problem'

export const problemCount = (containers: readonly Container[]): number => containers.filter(isProblem).length

export const runningCount = (containers: readonly Container[]): number => containers.filter((c) => c.state === 'running').length

/** 문제만 보기: 문제가 없는 스택은 빠진다. keep은 보고 있는 것이라 나아도 남긴다 */
export function onlyProblems(stacks: readonly Stack[], keep?: string): Stack[] {
  return stacks.map((stack) => ({ ...stack, containers: stack.containers.filter((c) => c.id === keep || isProblem(c)) })).filter((stack) => stack.containers.length > 0)
}

/** 문제가 있는 것 먼저, 그다음 이름 차례(개요의 카드) */
export const problemsFirst = (containers: readonly Container[]): Container[] => [...containers].sort((a, b) => Number(isProblem(b)) - Number(isProblem(a)) || byName(a, b))

const ago = (label: string, at: number | undefined, now: number): string => (at === undefined ? label : now - at < minuteMs ? `${label} · 방금` : `${label} · ${duration(now - at)} 전`)

/** 낱말 뒤의 을·를. 영문과 숫자는 읽는 소리로: l·m·n과 받침으로 끝나는 숫자(0 1 3 6 7 8)는 을 */
export function objectMark(word: string): '을' | '를' {
  const last = [...word.replace(/[^0-9A-Za-z가-힣]/g, '')].pop() ?? ''
  const code = last.charCodeAt(0) - 0xac00
  if (code >= 0 && code <= 11171) return code % 28 ? '을' : '를'
  return /[lmnLMN013678]/.test(last) ? '을' : '를'
}

/** 읽는 소리가 받침으로 끝나는지. 영문은 l·m·n과 web·app처럼 모음 하나 뒤의 b·p·t·ck, 숫자는 0 1 3 6 7 8 */
function closed(word: string): boolean {
  const letters = word.replace(/[^0-9A-Za-z가-힣]/g, '')
  const last = [...letters].pop() ?? ''
  const code = last.charCodeAt(0) - 0xac00
  if (code >= 0 && code <= 11171) return code % 28 !== 0
  return /[lmnLMN013678]$/.test(letters) || /(^|[^aeiou])[aeiou](b|p|pp|t|ck)$/i.test(letters)
}

/** 은·는 */
export const topicMark = (word: string): '은' | '는' => (closed(word) ? '은' : '는')

/** 며칠 전에 지웠는지 */
export function removedWhen(at: number, now: number): string {
  const day = (time: number): number => new Date(time).setHours(0, 0, 0, 0)
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  return days <= 0 ? '오늘 지움' : days === 1 ? '어제 지움' : `${days}일 전 지움`
}

/** 삭제 확인 창의 줄. partial은 목록을 다 읽지 않은 것 */
export function removeText(container: Container, containers: readonly Container[], user: string, partial: boolean): string[] {
  const { compose } = container
  // 이름 없는 볼륨의 이름은 16진수 64자
  const volumes = [...new Set(container.mounts.flatMap((m) => (m.type === 'volume' ? [m.name ?? m.source] : [])))]
  const named = volumes.filter((name) => !/^[0-9a-f]{64}$/.test(name) && !name.startsWith('/'))
  const others = volumes.length - named.length
  const left = named.length
    ? `볼륨은 남아요: ${named.map((one) => revealed(one)).join(', ')}${others ? ` 외 ${others}개` : ''}`
    : others || container.manyMounts
      ? '볼륨과 이미지는 남아요'
      : '이미지는 남아요'
  const lines = ['컨테이너 안에만 있던 파일과 로그는 되돌릴 수 없어요.', left]
  // compose run으로 띄운 것은 재배포해도 생기지 않는다
  if (!compose) return [...lines, '[다시 켜기]에서 다시 띄울 수 있어요. 환경변수 값은 기억하지 않아요']
  if (compose.oneoff) return [...lines, '다시 켜려면 처음 띄운 명령으로 새로 만들어야 해요']
  const files = compose.inexact ? [] : compose.configFiles
  if (containers.some((c) => c.id !== container.id && c.compose?.project === compose.project)) return [...lines, files.length ? 'compose 재배포를 누르면 다시 생겨요' : '다시 켜려면 서버에서 직접 실행해야 해요']
  if (partial) return [...lines, '같은 스택의 다른 컨테이너를 다 확인하지 못했어요']
  return [...lines, `이 스택의 마지막 컨테이너라 목록에서 스택도 사라져요. ${files.length ? `[다시 켜기]에서 다시 띄울 수 있어요: ${files.map((file) => revealed(tilde(file, user))).join(', ')}` : '다시 켜려면 서버에서 직접 실행해야 해요'}`]
}

/** 확인 창의 줄. dependents는 이것을 필요로 하고 지금 도는 것의 이름. 이름 뒤에 "컨테이너"를 붙여 조사가 틀리지 않게 한다 */
export function confirmText(container: Pick<Container, 'restartPolicy'>, dependents: readonly string[], change: 'stop' | 'restart', name: string): string[] {
  const lines: string[] = []
  if (dependents.length > 0) {
    const who = dependents.length > 3 ? `${dependents[0]} 외 ${dependents.length - 1}개가` : `${dependents.join(', ')} 컨테이너가`
    lines.push(`${who} ${name} 컨테이너를 필요로 해요. ${change === 'stop' ? '정지하면 제대로 동작하지 않을 수 있어요' : '재시작하면 잠깐 끊길 수 있어요'}`)
  }
  if (change === 'stop' && container.restartPolicy === 'always') lines.push('서버를 다시 켜면 저절로 시작돼요')
  return lines
}

/** 상태 한 줄. now는 값을 읽은 때 */
export function stateText(c: Container, now: number): string {
  const verdict = judgeContainer(c)
  if (verdict.kind === 'problem') {
    if (verdict.why === 'unhealthy') return '헬스체크 실패'
    if (verdict.why === 'restarting') return '재시작 반복 중'
    if (verdict.why === 'oom') return ago('메모리 부족으로 꺼짐', c.finishedAt, now)
    if (verdict.why === 'exit-code') return ago(`오류로 꺼짐 (${c.exitCode})`, c.finishedAt, now)
    return '망가짐'
  }
  if (verdict.kind === 'running') {
    if (c.health === 'starting') return '헬스체크 중'
    return c.startedAt === undefined ? '실행' : now - c.startedAt < minuteMs ? '방금 시작' : `${duration(now - c.startedAt)}째 실행`
  }
  if (verdict.kind === 'paused') return '일시정지'
  if (verdict.kind === 'unknown') return '상태를 몰라요'
  return c.state === 'created' ? '시작한 적 없음' : ago('멈춤', c.finishedAt, now)
}

/** 좁은 목록의 짧은 까닭. 문제가 아니면 undefined */
export function shortWhy(c: Container): string | undefined {
  const verdict = judgeContainer(c)
  if (verdict.kind !== 'problem') return undefined
  return { dead: '망가짐', oom: '메모리 부족', restarting: '재시작 반복', unhealthy: '헬스체크 실패', 'exit-code': '오류' }[verdict.why]
}

/** 좁은 목록의 값 자리에 서는 상태. 도는 것은 CPU가 선다 */
export const idleText = (c: Container): string => (c.state === 'paused' ? '일시정지' : c.state === 'created' ? '시작 전' : '멈춤')

export type Look = 'running' | 'problem' | 'off'

export function lookOf(c: Container): Look {
  const { kind } = judgeContainer(c)
  return kind === 'problem' ? 'problem' : kind === 'running' ? 'running' : 'off'
}

export type Reach = 'public' | 'local' | 'inner'

export const REACH: Record<Reach, string> = { public: '밖에서 접속할 수 있음', local: '이 서버만', inner: '컨테이너끼리만' }

export interface PortItem {
  /** "80", "9000-9002", "53/udp" */
  text: string
  reach: Reach
}

const span = (from: number, count: number, proto: ContainerPort['proto']): string => `${count > 0 ? `${from}-${from + count}` : from}${proto === 'tcp' ? '' : `/${proto}`}`
const isLocal = (ip: string): boolean => /^(127\.|::1$|::ffff:127\.)/.test(ip)

/** 이어진 포트는 서버 쪽 번호로, 같은 번호의 IPv4·IPv6는 하나로. 안쪽에만 연 것은 뒤에 */
export function portItems(ports: readonly ContainerPort[]): PortItem[] {
  const published = new Map<string, Reach>()
  const inner: string[] = []
  for (const port of ports) {
    const count = (port.containerTo ?? port.container) - port.container
    if (!port.host) {
      inner.push(span(port.container, count, port.proto))
      continue
    }
    const text = span(port.host.port, count, port.proto)
    const reach: Reach = isLocal(port.host.ip) ? 'local' : 'public'
    if (published.get(text) !== 'public') published.set(text, reach)
  }
  return [...[...published].map(([text, reach]) => ({ text, reach })), ...[...new Set(inner)].map((text) => ({ text, reach: 'inner' as const }))]
}

export interface PortsText {
  /** 앞의 몇 개. 넘치면 "외 2개". 안쪽 것은 "5432 컨테이너끼리만"이라고 inner에 */
  main: string
  inner: string
  /** 밖에서·이 서버만 */
  reach: string
  /** 밖에서 접속할 수 있는 것이 있다 */
  outside?: true
  /** 전부. 말풍선 */
  all: string
}

export function portsText(c: Pick<Container, 'ports' | 'manyPorts' | 'hostNetwork'>): PortsText {
  if (c.manyPorts) return { main: '포트 많음', inner: '', reach: '', all: '연 포트가 아주 많아 읽지 않았어요' }
  const items = portItems(c.ports)
  if (items.length === 0) return { main: '', inner: '', reach: c.hostNetwork ? '호스트 네트워크' : '', all: '' }
  const shown = items.slice(0, portsShownMax)
  const more = items.length - shown.length
  const published = shown.filter((p) => p.reach !== 'inner')
  const reaches = new Set(items.filter((p) => p.reach !== 'inner').map((p) => p.reach))
  const main = published.map((p) => p.text).join(', ')
  const inner = shown.filter((p) => p.reach === 'inner').map((p) => `${p.text} ${REACH.inner}`).join(', ')
  const tail = more > 0 ? ` 외 ${more}개` : ''
  return {
    main: inner ? main : main + tail,
    inner: inner ? inner + tail : '',
    ...(reaches.has('public') && { outside: true as const }),
    reach: reaches.size === 2 ? '일부는 밖에서 접속할 수 있음' : reaches.has('public') ? REACH.public : reaches.has('local') ? REACH.local : '',
    all: items.map((p) => `${p.text} · ${REACH[p.reach]}`).join('\n')
  }
}

export const cpuText = (usage: ContainerUsage | undefined): string => (usage?.cpuPercent === undefined ? '—' : `${Math.round(usage.cpuPercent * 10) / 10}%`)
export const memoryText = (usage: ContainerUsage | undefined): string => (usage?.memoryBytes === undefined ? '—' : size(usage.memoryBytes))

export interface Picked {
  id: string
  name: string
}

/** 고른 것을 따라간다. 다시 만들어져 번호가 바뀌면 이름으로. 없어졌으면 undefined */
export function follow(picked: Picked, containers: readonly Container[]): Picked | undefined {
  const found = containers.find((c) => c.id === picked.id) ?? containers.find((c) => c.name === picked.name)
  return found && { id: found.id, name: found.name }
}

/** 목록의 차례에서 위아래로. 끝에서는 그대로 */
export function step(stacks: readonly Stack[], id: string, by: 1 | -1): Container | undefined {
  const all = stacks.flatMap((stack) => stack.containers)
  const at = all.findIndex((c) => c.id === id)
  return at < 0 ? all[0] : all[Math.max(0, Math.min(all.length - 1, at + by))]
}

type Problem = NonNullable<ContainersView['problem']>

const FAILED: Record<Extract<Problem, { state: 'failed' }>['why'], string> = {
  timeout: '서버가 늦게 답해요',
  resting: '서버가 늦게 답해요',
  lost: '연결이 끊겼어요',
  'too-big': '답이 너무 커요',
  'no-timeout': '이 서버에는 timeout 명령이 없어서 관리자 권한으로 읽지 못해요',
  failed: '명령이 실패했어요'
}

export interface Notice {
  title: string
  /** 둘째 줄 */
  detail?: string
  /** 말풍선 */
  tip?: string
  action?: 'retry' | 'password'
}

/** 읽지 못할 때 가운데에 보이는 것 */
export function noticeOf(problem: Problem, server: { user: string }, mac: boolean): Notice {
  switch (problem.state) {
    case 'none':
      return { title: 'Docker를 찾지 못했어요', tip: problem.searched.length > 0 ? `찾아본 곳\n${problem.searched.join('\n')}` : undefined, action: 'retry' }
    case 'podman':
      return { title: 'Podman은 아직 볼 수 없어요' }
    case 'down':
      return { title: 'Docker가 꺼져 있어요', detail: mac ? 'Docker 앱을 켜 주세요' : 'sudo systemctl start docker', action: 'retry' }
    case 'denied':
      return problem.sudo === 'password'
        ? { title: '컨테이너를 보려면 관리자 권한이 필요해요', action: 'password' }
        : { title: '이 계정으로는 컨테이너를 볼 수 없어요', detail: `docker 그룹에 ${server.user} 계정을 넣으면 보여요`, action: 'retry' }
    case 'remote':
      return { title: '이 서버의 docker가 다른 컴퓨터를 보고 있어요', detail: '이 서버의 것이 아니라서 읽지 않아요' }
    case 'failed':
      return { title: '컨테이너를 읽지 못했어요', detail: FAILED[problem.why], action: 'retry' }
  }
}

/** 앞의 값을 둔 채 머리 아래에 붙이는 까닭 */
export function staleWhy(problem: Problem, server: { user: string }, mac: boolean): string {
  if (problem.state === 'failed') return FAILED[problem.why]
  if (problem.state === 'denied') return problem.sudo === 'password' ? '관리자 권한이 필요해요' : '이 계정으로는 볼 수 없어요'
  return noticeOf(problem, server, mac).title
}

/** 여러 경로가 든 한 줄에서도 홈 아래는 ~로 */
export const tildeAll = (command: string, user: string): string => command.replace(/ (\/[^ ']+)/g, (_, path: string) => ` ${tilde(path, user)}`)

/** 재배포가 읽는 파일: 목록이 준 compose 경로, 그 폴더와 작업 폴더의 .env, 명령의 --env-file */
export function composeReads(command: string, project: string, containers: readonly Container[]): Set<string> {
  const paths = new Set<string>()
  for (const { compose } of containers) {
    if (compose?.project !== project) continue
    for (const file of compose.configFiles) paths.add(file).add(`${file.slice(0, file.lastIndexOf('/'))}/.env`)
    if (compose.workingDir) paths.add(`${compose.workingDir}/.env`)
  }
  for (const [, quoted, plain] of command.matchAll(/ --env-file (?:'((?:[^']|'\\'')*)'|(\S+))/g)) paths.add(plain ?? quoted!.replaceAll("'\\''", "'"))
  return paths
}

/** [이미지 새로 빌드] 아래의 말 */
export const buildsText = (names: readonly string[]): string => {
  const said = names.length > 1 ? `${names[0]} 외 ${names.length - 1}개` : (names[0] ?? '')
  return `${said}${topicMark(said)} Dockerfile로 만들어요`
}

const someNames = (names: readonly string[]): string => (names.length > 3 ? `${names.slice(0, 3).join(', ')} 외 ${names.length - 3}개` : names.join(', '))

const COMPOSE_ACTIONS: Record<ComposeService['action'], { label: string; why?: string }> = {
  config: { label: '다시 만듦', why: '설정이 바뀜' },
  image: { label: '다시 만듦', why: '이미지가 바뀜' },
  create: { label: '새로 만듦' },
  start: { label: '시작함' },
  orphan: { label: '그대로 둠', why: '파일에 없음' },
  same: { label: '그대로' },
  newer: { label: '새 이미지가 있으면 다시 만듦' },
  unknown: { label: '서비스' }
}

export interface ComposeGroup {
  label: string
  why?: string
  names: string
  /** 접기 전의 전부 */
  all: string
}

/** 확인 창의 줄: 같은 일이 생기는 서비스끼리 */
export function composeGroups(services: readonly ComposeService[]): ComposeGroup[] {
  return (Object.keys(COMPOSE_ACTIONS) as ComposeService['action'][]).flatMap((action) => {
    const names = services.filter((one) => one.action === action).map((one) => one.name)
    if (names.length === 0) return []
    const { label, why } = COMPOSE_ACTIONS[action]
    return [{ label, ...(why && { why }), names: someNames(names), all: names.join(', ') }]
  })
}

/** "nginx 다시 만듦 · bot, redis 그대로". 미리 볼 수 없었으면 없다 */
export function composeSummary(services: readonly ComposeService[]): string {
  const said = new Map<string, string[]>()
  for (const { name, action } of services) {
    // 'newer'는 정말 다시 만들었는지 모른다
    if (action === 'unknown' || action === 'orphan' || action === 'newer') continue
    const label = COMPOSE_ACTIONS[action].label
    said.set(label, [...(said.get(label) ?? []), name])
  }
  return [...said].map(([label, names]) => `${someNames(names)} ${label}`).join(' · ')
}

/** 끝난 뒤의 말. 목록을 견주지 못했으면 미리 본 것 가운데 확실한 것만 */
export function composeDone({ changes, services }: Pick<ComposeRun, 'changes' | 'services'>): string {
  if (!changes) return composeSummary(services)
  const said = ([['remade', '다시 만듦'], ['created', '새로 만듦'], ['started', '시작함']] as const).flatMap(([key, label]) => (changes[key].length ? [`${label}: ${someNames(changes[key])}`] : []))
  return said.join(' · ') || '바뀐 것 없음'
}

/** '가' 앞의 말에 붙는 것 */
export const subjectMark = (word: string): '이' | '가' => (objectMark(word) === '을' ? '이' : '가')

/** 도는 동안의 말: 다시 만들거나 새로 만들거나 시작하는 것만 */
export function composeDoing(services: readonly ComposeService[]): string {
  const doing = (actions: readonly ComposeService['action'][], verb: string): string[] => {
    const names = services.filter((s) => actions.includes(s.action)).map((s) => s.name)
    return names.length ? [`${someNames(names)} ${verb}`] : []
  }
  return [...doing(['config', 'image'], '다시 만드는 중'), ...doing(['create'], '새로 만드는 중'), ...doing(['start'], '시작하는 중')].join(' · ')
}

export const runTime = (ms: number, running: boolean): string => (ms >= 60_000 ? duration(ms) : running ? `${Math.floor(ms / 1000)}초` : `${(ms / 1000).toFixed(1)}초`)

/** 다시 만드는(잠깐 꺼지는) 컨테이너의 밖에 연 포트와, 접속하는 길이 있는지 */
export function redeployRisk(plan: ComposePlan, containers: readonly Container[]): { ports: string[]; access: boolean } {
  const remade = new Set(plan.services.filter((s) => s.action === 'config' || s.action === 'image' || s.action === 'newer' || s.action === 'unknown').map((s) => s.name))
  const hit = containers.filter((c) => c.state === 'running' && c.compose?.project === plan.project && !c.compose.oneoff && remade.has(c.compose.service))
  // 미리 볼 수 없으면 포트가 끊긴다고 말하지 않는다
  const ports = plan.blind ? [] : [...new Set(hit.flatMap((c) => portItems(c.ports).filter((p) => p.reach === 'public').map((p) => p.text)))]
  return { ports, access: hit.some(carriesAccess) }
}

/** 재배포의 끝을 못 본 까닭. next는 이제 할 일 */
export function composeUnseen({ unseen }: Pick<ComposeRun, 'unseen'>): { title: string; next: string } {
  const goes = '서버에서는 끝까지 해요. 목록에서 확인해 주세요'
  if (unseen === 'late') return { title: '오래 걸려 끝을 보지 못했어요', next: goes }
  if (unseen === 'noend') return { title: '끝을 보지 못했어요', next: '목록에서 확인해 주세요' }
  return { title: '연결이 끊겨 끝을 보지 못했어요', next: goes }
}

/** [다시 켜기]의 파일 줄에 무엇을 둘지. status는 그 스택의 하는 중이거나 닫지 않은 결과 */
export function reviveRow(row: Pick<ReviveFile, 'running' | 'total' | 'missing' | 'project'>, status: ComposeStatus | undefined): { bring: boolean; button: boolean; redeploy: boolean } {
  if (row.missing) return { bring: false, button: false, redeploy: false }
  const stopped = row.total === 0 || row.running < row.total
  // 일부만 생기고 실패하면 '실행 1 / 1'이다. 파일의 서비스 수는 모르니 결과가 남아 있으면 보이고, 다 도는 줄에서도 이어서 할 수 있게 한다
  return { bring: stopped || (status !== undefined && status !== 'done'), button: stopped, redeploy: !stopped && row.project !== undefined }
}

/** 찾는 중에 끊겨 실패한 것은 다시 붙으면 한 번 다시 찾는다. cut은 그사이 읽을 수 없던 적이 있다 */
export function retryFind(cut: boolean, off: boolean, searched: ReviveList['searched'], searching: boolean): { cut: boolean; find: boolean } {
  if (off) return { cut: true, find: false }
  if (cut && !searching && searched === 'failed') return { cut: false, find: true }
  return { cut: cut && searched !== 'done' && searched !== 'more', find: false }
}

/** 이미지를 만든 지 */
export function madeAgo(at: number, now: number): string {
  const days = Math.max(0, Math.floor((now - at) / dayMs))
  if (days < 1) return '오늘 만듦'
  if (days < 7) return `${days}일 전에 만듦`
  if (days < 30) return `${Math.floor(days / 7)}주 전에 만듦`
  return days < 365 ? `${Math.floor(days / 30)}개월 전에 만듦` : `${Math.floor(days / 365)}년 전에 만듦`
}

export const usedByText = (names: readonly string[]): string => (names.length === 0 ? '쓰는 컨테이너 없음' : names.length === 1 ? names[0]! : `${names[0]} 외 ${names.length - 1}개`)

export const staleText = (stale: NonNullable<ImageRow['stale']>): string => {
  const name = stale.length === 1 ? stale[0]!.name : `${stale[0]!.name} 외 ${stale.length - 1}개`
  return `${name}${subjectMark(name)} 옛 이미지로 돌아요`
}

export const staleTip = (stale: NonNullable<ImageRow['stale']>): string =>
  [stale.some((one) => one.compose) && '재배포하면 새 이미지로 바뀌어요', stale.some((one) => !one.compose) && '지우고 다시 띄우면 새 이미지로 바뀌어요'].filter(Boolean).join('\n')

export const LOST_WORDS = '연결이 끊겼어요. 다시 붙으면 이어서 보여요'
/** 붙어 있는데 비밀번호를 기다리는 것 */
export const lostWords = (lost: Lost): string => (lost === 'password' ? '관리자 비밀번호를 넣으면 이어서 보여요' : LOST_WORDS)
export const lostShort = (lost: Lost): string => (lost === 'password' ? '비밀번호 필요' : '연결 끊김')

/** 앱이 채우지 않는 설정의 이름 */
const MISSING: Record<string, string> = { memory: '메모리 제한', cpu: 'CPU 제한', user: '사용자 지정', log: '로그 설정', 'add-host': '--add-host', workdir: '작업 폴더', healthcheck: '헬스체크', entrypoint: '--entrypoint', hostname: '호스트 이름', tty: '-it', 'auto-remove': '--rm' }

export const missingText = (words: readonly string[]): string => words.map((word) => (Object.hasOwn(MISSING, word) ? MISSING[word]! : `--${word}`)).join(', ')

/** 닫는 따옴표의 자리. "…" 안의 \는 다음 글자를 넘긴다 */
function closing(text: string, quote: string): number {
  for (let i = 1; i < text.length; i++) {
    if (quote === '"' && text[i] === '\\') i++
    else if (text[i] === quote) return i
  }
  return -1
}

/**
 * compose의 .env처럼 읽는다: 'export '를 떼고, 앞뒤 따옴표를 벗기고, 따옴표 밖의 공백 뒤 #부터는 주석.
 * bad는 뺀 줄의 번호(1부터). 뺀 줄의 글은 값일 수 있어 내보내지 않는다: 키 글(BEGIN부터 END까지),
 * 여러 줄에 걸친 따옴표, '='뿐인 뒤(base64의 끝)가 이름이 되지 않게
 */
export function envLines(text: string): { env: { name: string; value: string }[]; bad: number[] } {
  const env: { name: string; value: string }[] = []
  const bad: number[] = []
  /** 이것이 나오는 줄까지 버린다 */
  let until: string | undefined
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '')
    const begins = line.includes('-----BEGIN')
    if (until !== undefined || (begins && !line.includes('-----END'))) {
      bad.push(i + 1)
      until ??= '-----END'
      if (line.includes(until)) until = undefined
      return
    }
    if (!line.trim() || line.trimStart().startsWith('#')) return
    const words = line.replace(/^\s*export\s+/, '')
    const at = words.indexOf('=')
    const name = words.slice(0, Math.max(0, at)).trim()
    const after = words.slice(at + 1)
    let value = after.trim()
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : undefined
    if (quote) {
      const end = closing(value, quote)
      if (end < 0) {
        until = quote
        bad.push(i + 1)
        return
      }
      value = value.slice(1, end)
      if (quote === '"') value = value.replace(/\\(["\\])/g, '$1')
    } else value = after.split(/\s#/)[0]!.trim()
    if (envName(name) && !/^=+$/.test(after.trim())) env.push({ name, value })
    else bad.push(i + 1)
  })
  return { env, bad }
}

/** 뺀 줄의 번호. 많으면 앞의 것만 */
export const skippedText = (bad: readonly number[]): string => `${bad.slice(0, 10).join(', ')}번째 줄${bad.length > 10 ? ` 외 ${bad.length - 10}줄` : ''}은 이름=값 모양이 아니라 뺐어요`

/** 붙여 넣은 것을 칸에 더한다. 같은 이름은 값을 바꾼다 */
export function mergeEnv(env: RunSpec['env'], added: RunSpec['env']): RunSpec['env'] {
  const next = env.map((one) => ({ ...one }))
  for (const one of added) {
    const same = next.find((row) => row.name === one.name)
    if (same) same.value = one.value
    else next.push({ ...one })
  }
  // 처음부터 있던 빈 줄은 뺀다
  return next.filter((one) => one.name !== '' || one.value !== '')
}

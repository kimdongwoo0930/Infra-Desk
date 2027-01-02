// compose 재배포의 판단. 서버가 준 글(거르지 않은 라벨)을 읽어 받지 않을 것을 가리고, 해시와 견줘 서비스마다
// 어떻게 되는지 정한다. 순수한 함수만
import { upFlags, type UpOptions } from '../../shared/rules/upOptions'
import type { ComposeAction, ComposeRefusal, ComposeService } from '../../shared/models/containers'
import { BEGIN, END } from '../commands/containers/common/frame'
import { PROJECT, type ComposeStack } from '../commands/containers/common/compose'
import { containerComposeVarsMax, containerItemsMax } from '../config/containers'

export interface ComposeContainer {
  id: string
  image: string
  imageId: string
  state: string
  service: string
  hash: string
  /** 지금 그 이미지 이름이 가리키는 번호. 알 수 없으면 빈 글 */
  current: string
}

export type Inspected = { stack: ComposeStack; containers: ComposeContainer[] } | { refused: ComposeRefusal } | { problem: 'gone' | 'slow' | 'failed' }

/** 답의 줄. 끝까지 오지 않았으면 undefined */
export function answerLines(stdout: string): string[] | undefined {
  const from = stdout.indexOf(`${BEGIN}\n`)
  const to = stdout.lastIndexOf(`\n${END}`)
  return from < 0 || to < from ? undefined : stdout.slice(from + BEGIN.length + 1, to).split('\n')
}

const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/
const SERVICE = /^[A-Za-z0-9._-]{1,200}$/

/** 절대 경로만. 옵션(-)이나 주소(oci://, https://, git@…)는 /로 시작하지 않는다 */
const isPath = (path: string): boolean => path.startsWith('/') && !CONTROL.test(path)

function record(text: string): Record<string, string> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null) return undefined
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, typeof one === 'string' ? one : '']))
  } catch {
    return undefined
  }
}

export function readInspect(stdout: string, project: string): Inspected {
  const lines = answerLines(stdout)
  if (!lines) return { problem: 'failed' }
  if (lines.includes('untrusted')) return { refused: 'untrusted' }
  if (lines.includes('gone')) return { problem: 'gone' }
  if (lines.includes('slow')) return { problem: 'slow' }
  if (lines.includes('many')) return { refused: 'many' }
  const found: (Record<string, string> & { current?: string; image?: string })[] = []
  let imageLabeled = false
  let broken = false
  for (const line of lines) {
    if (line.startsWith('c ')) {
      const one = record(line.slice(2))
      if (one) found.push(one)
      else broken = true
    } else if (line.startsWith('i ')) {
      const [, id = '', current = ''] = line.split(' ')
      const one = found.at(-1)
      if (one && one['id'] === id) one.current = current
    } else if (line.startsWith('l ')) {
      const labels = record(line.slice(2))
      if (!labels) broken = true
      else if (labels['files'] || labels['dir'] || labels['env']) imageLabeled = true
    }
  }
  if (broken) return { problem: 'failed' }
  // compose run으로 띄운 한 번짜리는 서비스가 아니다
  const services = found.filter((one) => one['oneoff'] !== 'True')
  if (services.length === 0) return { refused: 'gone' }
  // 이미지를 만든 사람이 라벨로 스택에 끼어들 수 있다
  if (imageLabeled) return { refused: 'image-labels' }
  // v1은 경로를 상대로 적기도 한다. 경로를 보기 전에 알린다
  if (services.some((one) => one['version']?.startsWith('1.'))) return { refused: 'v1' }
  const first = services[0]!
  if (services.some((one) => one['project'] !== project || one['files'] !== first['files'] || one['dir'] !== first['dir'] || one['env'] !== first['env'])) return { refused: 'differs' }
  const files = first['files'] ? first['files'].split(',') : []
  const envFiles = first['env'] ? first['env'].split(',') : []
  const workingDir = first['dir'] ?? ''
  if (!PROJECT.test(project) || files.length === 0 || files.length > containerItemsMax || envFiles.length > containerItemsMax || ![workingDir, ...files, ...envFiles].every(isPath)) return { refused: 'path' }
  if (services.some((one) => !SERVICE.test(one['service'] ?? ''))) return { refused: 'differs' }
  return {
    stack: { project, workingDir, files, envFiles },
    containers: services.map((one) => ({ id: one['id']!, image: one['image'] ?? '', imageId: one['imageId'] ?? '', state: one['state'] ?? '', service: one['service']!, hash: one['hash'] ?? '', current: one.current ?? '' }))
  }
}

/** 이미지 번호 → 라벨에 compose 경로가 적혀 있는지. 읽지 못한 것은 없다 */
export function readImageLabels(stdout: string): Map<string, boolean> | undefined {
  const lines = answerLines(stdout)
  if (!lines || lines.includes('untrusted')) return undefined
  const found = new Map<string, boolean>()
  let image = ''
  for (const line of lines) {
    if (line.startsWith('i ')) image = line.slice(2)
    else if (line.startsWith('l ') && image) {
      const labels = record(line.slice(2))
      if (labels) found.set(image, Boolean(labels['files'] || labels['dir'] || labels['env']))
      image = ''
    }
  }
  return found
}

export interface Refusal {
  refused: ComposeRefusal
  /** 보낸 목록의 몇 번째 */
  at?: number
  /** 그 경로의 윗폴더에서 막혔으면 /에서 몇 번째인지(0은 /) */
  depth?: number
}

export type Checked = 'ok' | 'failed' | Refusal

const REFUSALS: readonly ComposeRefusal[] = ['notfile', 'unsafe', 'owner', 'noname', 'badfile', 'nocompose', 'untrusted', 'busy']

/** 거절 낱말과, 어느 자리인지의 번호(보낸 목록의 몇 번째) */
function refusalOf(lines: readonly string[]): Refusal | undefined {
  for (const line of lines) {
    const [, word, at, depth] = /^([a-z]+)(?: (\d{1,4}))?(?: (\d{1,3}))?$/.exec(line) ?? []
    const refused = REFUSALS.find((one) => one === word)
    if (refused) return { refused, ...(at !== undefined && { at: Number(at) }), ...(depth !== undefined && { depth: Number(depth) }) }
  }
  return undefined
}

export function readChecked(stdout: string): Checked {
  const lines = answerLines(stdout)
  if (!lines) return 'failed'
  return refusalOf(lines) ?? (lines.includes('ok') ? 'ok' : 'failed')
}

/** compose에게 물은 이름. 이름이 없거나 검사에 걸렸으면 그 까닭 */
export function readNamed(stdout: string): { name: string } | Refusal | 'failed' {
  const lines = answerLines(stdout)
  if (!lines) return 'failed'
  const name = lines.find((line) => line.startsWith('name '))?.slice(5)
  return refusalOf(lines) ?? (name !== undefined && PROJECT.test(name) ? { name } : 'failed')
}

/** override 파일의 이름. 없으면 undefined */
export const readOverride = (stdout: string): string | undefined => answerLines(stdout)?.find((line) => line.startsWith('override '))?.slice(9)

export interface Hashes {
  home: string
  /** "서비스 해시" 줄. 차례대로. 미리 볼 수 없으면 없다 */
  lines?: string[]
  /** 파일을 읽을 수 없어 구하지 않았다 */
  unreadable?: true
  /** 서버에 값이 없는 변수의 이름 */
  unset?: string[]
  unsetMore?: true
  refused?: ComposeRefusal
  /** build:가 있는 서비스 */
  builds?: string[]
  canPull?: true
  /** refused가 가리키는 자리 */
  at?: number
  depth?: number
}

export function readHashes(stdout: string): Hashes | undefined {
  const lines = answerLines(stdout)
  const home = lines?.find((line) => line.startsWith('home '))?.slice(5)
  if (!lines || !home || !isPath(home)) return undefined
  const refused = refusalOf(lines)
  if (refused) return { home, ...refused }
  const at = lines.indexOf('hashes')
  const builds = lines.slice(0, Math.max(0, at)).flatMap((line) => /^build ([A-Za-z0-9._-]{1,200})$/.exec(line)?.[1] ?? [])
  const can = { ...(builds.length && { builds }), ...(lines.includes('canpull') && { canPull: true as const }) }
  const hashes = at < 0 ? [] : lines.slice(at + 1).filter((line) => /^[A-Za-z0-9._-]+ [0-9a-f]{64}$/.test(line))
  const unset = at < 0 ? [] : lines.slice(at + 1).flatMap((line) => /^unset ([A-Za-z_][A-Za-z0-9_]{0,63})$/.exec(line)?.[1] ?? [])
  if (!hashes.length) return { home, ...can, ...(lines.includes('unreadable') && { unreadable: true as const }) }
  return { home, ...can, lines: hashes, ...(unset.length && { unset: unset.slice(0, containerComposeVarsMax) }), ...(unset.length > containerComposeVarsMax && { unsetMore: true as const }) }
}

const LIVE: readonly string[] = ['running', 'restarting', 'paused']
const ORDER: readonly ComposeAction[] = ['config', 'image', 'create', 'start', 'newer', 'orphan', 'same', 'unknown']

/** hashes가 없으면(미리 볼 수 없음) 있는 서비스만, 모두 'unknown' */
export function servicesOf(containers: readonly ComposeContainer[], hashes: readonly string[] | undefined): ComposeService[] {
  const inFile = new Map((hashes ?? []).map((line) => line.split(' ') as [string, string]))
  const running = new Map<string, ComposeContainer[]>()
  for (const one of containers) running.set(one.service, [...(running.get(one.service) ?? []), one])
  const actionOf = (name: string, mine: readonly ComposeContainer[]): ComposeAction => {
    if (!hashes) return 'unknown'
    const hash = inFile.get(name)
    if (hash === undefined) return 'orphan'
    if (mine.length === 0) return 'create'
    if (mine.some((one) => one.hash !== hash)) return 'config'
    if (mine.some((one) => one.current && one.current !== one.imageId)) return 'image'
    return mine.some((one) => !LIVE.includes(one.state)) ? 'start' : 'same'
  }
  return [...new Set([...running.keys(), ...inFile.keys()])]
    .map((name) => ({ name, action: actionOf(name, running.get(name) ?? []) }))
    .sort((a, b) => ORDER.indexOf(a.action) - ORDER.indexOf(b.action) || (a.name < b.name ? -1 : 1))
}

const word = (path: string): string => (/^[A-Za-z0-9_@%+=:,./~-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`)

/** 화면과 기록에 보이는 한 줄. 실제로 보내는 것과 같은 뜻 */
export function commandOf({ project, workingDir, files, envFiles }: ComposeStack, options?: UpOptions): string {
  const own = files[0]!.slice(0, files[0]!.lastIndexOf('/')) || '/'
  return [
    'docker compose',
    `-p ${project}`,
    ...(workingDir === own ? [] : [`--project-directory ${word(workingDir)}`]),
    ...files.map((file) => `-f ${word(file)}`),
    ...envFiles.map((file) => `--env-file ${word(file)}`),
    `up -d${options ? upFlags(options) : ''}`
  ].join(' ')
}


// [다시 켜기]의 목록: 찾은 파일, 기억한 스택, 지운 컨테이너, 지금의 컨테이너를 첫 compose 파일의 경로로 합친다. 순수한 함수만
import type { Container, ReviveFile, ReviveRemoved, ReviveRun } from '../../shared/models/containers'
import { BASE_NAMES, OVERRIDE_NAMES } from '../../shared/rules/composeNames'
import { PROJECT } from '../commands/containers/common/compose'
import type { KnownStack } from '../store/knownStacks'
import type { RemovedContainer } from '../store/removedContainers'

export const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

const fits = (path: string): boolean => path.startsWith('/') && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\ufffd]/.test(path)
const usable = ({ project, workingDir, files, envFiles }: KnownStack): boolean => PROJECT.test(project) && files.length > 0 && [workingDir, ...files, ...envFiles].every(fits)

/** 지금의 컨테이너에서 기억해 둘 수 있는 스택. 한 번짜리, v1, 거르거나 자른 경로, 상대 경로는 뺀다 */
export function stacksSeen(containers: readonly Container[]): KnownStack[] {
  const found = new Map<string, KnownStack>()
  for (const { compose } of containers) {
    if (!compose || compose.oneoff || compose.inexact || compose.envInexact || compose.version?.startsWith('1.')) continue
    const stack = { project: compose.project, workingDir: compose.workingDir ?? '', files: compose.configFiles, envFiles: compose.envFiles ?? [] }
    if (usable(stack) && !found.has(stack.files[0]!)) found.set(stack.files[0]!, stack)
  }
  return [...found.values()]
}

/** 지운 컨테이너의 기록에서 */
export function stackOfRemoved({ compose }: RemovedContainer): KnownStack | undefined {
  if (!compose || compose.unusable || !compose.files[0]) return undefined
  const stack = { project: compose.project, workingDir: compose.workingDir ?? dirOf(compose.files[0]), files: compose.files, envFiles: compose.envFiles ?? [] }
  return usable(stack) ? stack : undefined
}

/** 찾은 파일을 한 줄씩으로. override는 docker가 고르는 기본 파일 하나에 붙고 혼자서는 줄이 아니다 */
export function filesOfFound(found: readonly string[]): string[][] {
  const all = new Set(found)
  const first = (dir: string, names: readonly string[]): string | undefined => names.map((name) => `${dir === '/' ? '' : dir}/${name}`).find((path) => all.has(path))
  return found
    .filter((path) => !OVERRIDE_NAMES.includes(nameOf(path)))
    .map((path) => {
      const dir = dirOf(path)
      const override = first(dir, BASE_NAMES) === path ? first(dir, OVERRIDE_NAMES) : undefined
      return override ? [path, override] : [path]
    })
}

export interface ReviveEntry {
  workingDir: string
  files: string[]
  envFiles: string[]
  project?: string
}

export interface ReviveSource {
  known: readonly KnownStack[]
  removed: readonly RemovedContainer[]
  containers: readonly Container[]
  found: readonly string[]
  /** 서버에 없다고 확인한 파일 */
  missing: ReadonlySet<string>
}

export interface MergedFile extends Omit<ReviveFile, 'at'> {
  entry: ReviveEntry
}

export function mergeRevive({ known, removed, containers, found, missing }: ReviveSource): { files: MergedFile[]; removed: Omit<ReviveRemoved, 'at'>[]; runs: Omit<ReviveRun, 'at'>[] } {
  const rows = new Map<string, { entry: ReviveEntry; known?: true }>()
  const add = (entry: ReviveEntry, kept: boolean): void => {
    const row = rows.get(entry.files[0]!)
    if (!row) rows.set(entry.files[0]!, { entry, ...(kept && { known: true as const }) })
    else if (kept) row.known = true
  }
  // 앞의 것이 이긴다: 지금의 것, 마지막으로 본 것, 지운 것, 찾은 것
  for (const stack of stacksSeen(containers)) add(stack, false)
  for (const stack of known) if (usable(stack)) add(stack, true)
  const records = [...removed].sort((a, b) => b.removedAt - a.removedAt)
  const groups = new Map(filesOfFound(found).map((files) => [files[0]!, files]))
  /**
   * 이미지의 라벨에서 온 것인지 확인한 적 없는 기록(0.0.6)은 찾기에서 나온 파일과 같을 때만.
   * 작업 폴더와 env 파일도 그 파일의 폴더여야 한다
   */
  const believed = (record: RemovedContainer): KnownStack | undefined => {
    const stack = stackOfRemoved(record)
    if (!stack || record.compose!.checked) return stack
    const dir = dirOf(stack.files[0]!)
    return JSON.stringify(groups.get(stack.files[0]!)) === JSON.stringify(stack.files) && stack.workingDir === dir && stack.envFiles.every((file) => dirOf(file) === dir) ? stack : undefined
  }
  for (const record of records) {
    const stack = believed(record)
    if (stack) add(stack, true)
  }
  for (const files of filesOfFound(found)) add({ files, workingDir: dirOf(files[0]!), envFiles: [] }, false)

  const files = [...rows.values()].map(({ entry, known }): MergedFile => {
    const path = entry.files[0]!
    const mine = containers.filter((c) => c.compose && !c.compose.oneoff && c.compose.configFiles[0] === path)
    const project = mine[0]?.compose!.project ?? entry.project
    return {
      entry,
      files: entry.files,
      name: project ?? nameOf(entry.workingDir),
      ...(project !== undefined && { project }),
      running: mine.filter((c) => c.state === 'running').length,
      total: mine.length,
      ...(mine.length === 0 && entry.files.some((file) => missing.has(file)) && { missing: true as const }),
      // 기억을 지우면 줄이 사라지는 것에만: 컨테이너가 있거나 찾은 파일이면 그대로 남는다
      ...(known && mine.length === 0 && !groups.has(path) && { known })
    }
  })
  files.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }) || (a.files[0]! < b.files[0]! ? -1 : 1))

  const here = new Set(containers.flatMap((c) => (c.compose && !c.compose.oneoff ? [`${c.compose.project}\n${c.compose.service}`] : [])))
  const gone = new Map<string, Omit<ReviveRemoved, 'at'>>()
  for (const record of records) {
    const stack = believed(record)
    const key = stack && `${stack.project}\n${record.compose!.service}`
    if (!key || here.has(key) || gone.has(key)) continue
    gone.set(key, { name: record.name, service: record.compose!.service, project: stack!.project, file: stack!.files[0]!, removedAt: record.removedAt })
  }
  // 따로 띄운 것: 이름마다 새것 하나. 같은 이름의 컨테이너가 있으면 숨긴다(기록은 그대로)
  const names = new Set(containers.map((c) => c.name))
  const runs = new Map<string, Omit<ReviveRun, 'at'>>()
  for (const { compose, name, image, removedAt } of records) if (!compose && !names.has(name) && !runs.has(name)) runs.set(name, { name, image, removedAt })
  return { files, removed: [...gone.values()], runs: [...runs.values()] }
}

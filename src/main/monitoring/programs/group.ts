// 프로세스를 화면의 줄로. 두 번의 차이로 CPU를 내고, 같은 이름·유닛·계정은 합친다. 순수한 계산
import type { ProgramRow } from '../../../shared/models/overview'
import { clockTicks, processRowsMax, processesAskMax, programUnseenOver } from '../../config/monitoring'
import type { ProcessOwner, ProcessSample, RawProcess } from './parse'

export interface Measured extends RawProcess {
  unit?: string
}

export const identity = (process: RawProcess): string => `${process.pid} ${process.start}`

/**
 * 리눅스: 앞의 것과의 차이로 서버 전체에서의 몫(%). 앞의 읽기 뒤에 시작한 것은 쓴 틱이 모두 그사이의 것이다.
 * 앞에서 못 본 옛것(상한)은 켜진 뒤의 틱이라 0
 */
export function measure(now: ProcessSample, before: ProcessSample | undefined): Measured[] {
  if (now.total === undefined) return now.processes
  const whole = before?.total === undefined ? 0 : now.total - before.total
  if (whole <= 0) return now.processes
  const ticks = new Map(before!.processes.map((p) => [identity(p), p.ticks ?? 0]))
  const after = before!.uptime === undefined ? Infinity : before!.uptime * (now.hz ?? clockTicks)
  return now.processes.map((p) => {
    const old = ticks.get(identity(p)) ?? (Number(p.start) > after ? 0 : (p.ticks ?? 0))
    return { ...p, cpu: Math.min(100, (Math.max(0, (p.ticks ?? 0) - old) / whole) * 100) }
  })
}

/** 서버가 바빴던 몫 가운데 표의 것으로 설명되지 않는 것(%). 두 읽기 사이에 시작하고 끝난 것이다. 다 보지 못하면 모른다 */
export function unseenShare(now: ProcessSample, before: ProcessSample | undefined, measured: readonly Measured[]): number | undefined {
  if (now.own || now.capped || before?.capped || now.total === undefined || now.busy === undefined || before?.total === undefined || before.busy === undefined) return undefined
  const whole = now.total - before.total
  if (whole <= 0) return undefined
  const rest = ((now.busy - before.busy) / whole) * 100 - measured.reduce((sum, p) => sum + (p.cpu ?? 0), 0)
  return rest > programUnseenOver ? Math.min(100, Math.round(rest)) : undefined
}

interface Sum {
  cpu?: number
  memory: number
}
const add = (into: Sum, from: Sum): void => {
  into.memory += from.memory
  if (from.cpu !== undefined) into.cpu = (into.cpu ?? 0) + from.cpu
}

/** key마다 합치고, CPU와 메모리에서 각각 앞의 rows개에 드는 것만 */
function top<T extends Sum>(rows: T[], limit: number): T[] {
  const by = (pick: (row: T) => number): T[] => [...rows].sort((a, b) => pick(b) - pick(a)).slice(0, limit)
  return [...new Set([...by((row) => row.cpu ?? 0), ...by((row) => row.memory)])]
}

/** 계정과 유닛을 물을 것: 많이 쓰는 이름의 프로세스들. 많이 쓰는 것부터 */
export function toAsk(processes: readonly Measured[]): Measured[] {
  const names = new Map<string, Sum & { members: Measured[] }>()
  for (const process of processes) {
    const found = names.get(process.name) ?? { memory: 0, members: [] }
    add(found, process)
    found.members.push(process)
    names.set(process.name, found)
  }
  const members = top([...names.values()], processRowsMax).map((group) => [...group.members].sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0) || b.memory - a.memory))
  // 이름마다 돌아가며 골라서 worker가 많은 하나가 자리를 다 쓰지 않게
  const picked: Measured[] = []
  for (let i = 0; picked.length < processesAskMax && members.some((list) => i < list.length); i++)
    for (const list of members) if (list[i] && picked.length < processesAskMax) picked.push(list[i]!)
  return picked
}

export function programRows(processes: readonly Measured[], owner: (process: Measured) => ProcessOwner | undefined): ProgramRow[] {
  const found = new Map<string, ProgramRow>()
  for (const process of processes) {
    // 묻지 않은 것은 남의 줄에 넣지 않는다. 이름은 누구나 지을 수 있다
    const { user = process.user, unit } = owner(process) ?? {}
    const key = JSON.stringify([process.name, unit, user])
    const row = found.get(key)
    if (row) {
      add(row, process)
      row.count++
    } else
      found.set(key, { name: process.name, ...(unit && { unit }), ...(user && { user }), count: 1, memory: process.memory, ...(process.cpu !== undefined && { cpu: process.cpu }) })
  }
  return top([...found.values()], processRowsMax)
}

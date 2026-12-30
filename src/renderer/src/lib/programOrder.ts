// 많이 쓰는 프로그램의 차례. 보고 있는 줄이 5초마다 뛰지 않게 붙들어 둘 수 있다
import type { ProgramRow } from '../../../shared/models/overview'

export type ProgramSort = 'cpu' | 'memory'

export const programKey = (row: ProgramRow): string => JSON.stringify([row.name, row.unit, row.user])

/** held가 있으면 그때의 차례 그대로(새것은 뒤에). 없으면 고른 것이 큰 차례, 같으면 다른 것, 이름 */
export function ordered(rows: readonly ProgramRow[], sort: ProgramSort, held: readonly string[] | null): ProgramRow[] {
  const other: ProgramSort = sort === 'cpu' ? 'memory' : 'cpu'
  const sorted = [...rows].sort((a, b) => (b[sort] ?? 0) - (a[sort] ?? 0) || (b[other] ?? 0) - (a[other] ?? 0) || a.name.localeCompare(b.name))
  if (!held) return sorted
  const at = new Map(held.map((key, i) => [key, i]))
  return sorted.sort((a, b) => (at.get(programKey(a)) ?? held.length) - (at.get(programKey(b)) ?? held.length))
}

// 같은 이름에 대한 답: 설정대로 정하고, 정말 물을 것만 남긴다. 화면 없이 시험한다
import type { NameAnswer, SameName } from '../../../../shared/models/transfer'
import type { Settings } from '../../../../shared/models'

export type OnSameName = Settings['files']['onSameName']
export type Do = NameAnswer['do']

/** 설정대로 할 수 있으면 그 답, 아니면 undefined(묻는다) */
export function bySetting(one: SameName, setting: OnSameName): NameAnswer | undefined {
  if (setting === 'skip') return { key: one.key, do: 'skip' }
  if (setting === 'rename') return { key: one.key, do: 'rename', name: one.suggested }
  if (setting === 'overwrite') {
    if (one.canOverwrite) return { key: one.key, do: 'overwrite' }
    if (one.canMerge) return { key: one.key, do: 'merge' }
  }
  return undefined
}

/** [남은 것에도 적용]한 답을 이것에 그대로 할 수 있으면 그 답. 적은 이름은 따라가지 않고 번호를 붙인다 */
export function applied(one: SameName, what: Do): NameAnswer | undefined {
  if (what === 'skip') return { key: one.key, do: 'skip' }
  if (what === 'rename') return { key: one.key, do: 'rename', name: one.suggested }
  if (what === 'overwrite') return one.canOverwrite ? { key: one.key, do: 'overwrite' } : undefined
  return one.canMerge ? { key: one.key, do: 'merge' } : undefined
}

/** 위의 폴더를 합치지 않기로 했으면 그 안의 것은 묻지 않는다. 아직 답이 없는 위는 합칠 수 있다고 본다 */
export function reached(one: SameName, same: SameName[], answers: ReadonlyMap<number, NameAnswer>): boolean {
  for (let key = one.within; key !== undefined; key = same.find((s) => s.key === key)?.within) {
    const answer = answers.get(key)
    if (answer && answer.do !== 'merge') return false
  }
  return true
}

/** 지금 것에 고른 what을 뒤의 것에도 적용하면 정말로 적용되는 수. 할 수 없어 다시 물을 것은 세지 않는다 */
export function restOf(same: SameName[], index: number, answers: ReadonlyMap<number, NameAnswer>, what: Do, setting: OnSameName = 'ask'): number {
  const now = same[index]!
  const next = new Map(answers).set(now.key, what === 'rename' ? { key: now.key, do: 'rename', name: now.suggested } : { key: now.key, do: what })
  let count = 0
  for (const one of same.slice(index + 1)) {
    if (next.has(one.key) || !reached(one, same, next)) continue
    const own = bySetting(one, setting)
    const answer = own ?? applied(one, what)
    if (!answer) continue
    next.set(one.key, answer)
    if (!own) count++
  }
  return count
}

/** 지금 것 뒤에 실제로 물을 수. 설정이나 [남은 것에도 적용]으로 정해지는 것은 세지 않는다. 답에 따라 줄 수 있다 */
export function toAsk(same: SameName[], index: number, answers: ReadonlyMap<number, NameAnswer>, setting: OnSameName, forAll?: Do): number {
  return same.slice(index + 1).filter((one) => reached(one, same, answers) && !bySetting(one, setting) && !(forAll && applied(one, forAll))).length
}

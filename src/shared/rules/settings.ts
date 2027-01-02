// 설정의 검사와 형식 변환. main과 가짜 구현이 같이 쓴다
import type { DeepPartial } from '../models/result'
import { pathMaxChars } from '../config/limits'
import { DEFAULT_SETTINGS, SETTING_RANGES, UPDATE_CHECK_HOURS } from '../config/settings'
import type { Settings } from '../models/settings'

/** 값이 몇 가지로 정해진 항목 */
const CHOICES: Record<string, readonly unknown[]> = {
  version: [DEFAULT_SETTINGS.version],
  'general.theme': ['dark', 'light', null],
  'general.updateCheckHours': UPDATE_CHECK_HOURS,
  'general.homeView': ['table', 'cards'],
  'containers.view': ['list', 'cards', 'board'],
  'files.onSameName': ['ask', 'overwrite', 'skip', 'rename']
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const rangeOf = (path: string): readonly [number, number] | undefined =>
  (SETTING_RANGES as Record<string, readonly [number, number]>)[path]

/** `__proto__` 같은 이름은 자기 필드로 보지 않는다 */
const own = (object: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(object, key) ? object[key] : undefined

function valid(value: unknown, template: unknown, path: string): boolean {
  const allowed = CHOICES[path]
  if (allowed) return allowed.includes(value)
  const range = rangeOf(path)
  if (range) return Number.isInteger(value) && (value as number) >= range[0] && (value as number) <= range[1]
  if (typeof template === 'string') return typeof value === 'string' && value.length > 0 && value.length <= pathMaxChars
  return typeof value === typeof template
}

const BAD = Symbol('틀린 값')

/**
 * 기본값의 모양대로 새 객체를 만든다. 모르는 필드는 버린다.
 * 틀린 값은 repair면 기본값이나 범위 안의 값이 되고, 아니면 전체가 BAD
 */
function shape(value: unknown, template: unknown, path: string, repair: boolean): unknown {
  if (isObject(template)) {
    if (!isObject(value)) return repair ? structuredClone(template) : BAD
    const result: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(template)) {
      const next = shape(own(value, key), child, path ? `${path}.${key}` : key, repair)
      if (next === BAD) return BAD
      result[key] = next
    }
    return result
  }
  if (valid(value, template, path)) return value
  if (!repair) return BAD
  const range = rangeOf(path)
  // 범위를 벗어난 숫자는 가까운 끝으로
  if (range && typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(range[1], Math.max(range[0], Math.round(value)))
  }
  return structuredClone(template)
}

/** 모든 필드가 맞아야 한다 */
export function parseSettings(value: unknown): Settings | null {
  const result = shape(value, DEFAULT_SETTINGS, '', false)
  return result === BAD ? null : (result as Settings)
}

/** 기본값에 있는 이름만 겹쳐 쓴다 */
export function mergeSettings<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T
  const result: Record<string, unknown> = { ...base }
  for (const key of Object.keys(base)) result[key] = mergeSettings(result[key], own(patch, key))
  return result as T
}

/** 바꾼 결과가 맞지 않으면 null */
export const applyPatch = (current: Settings, patch: DeepPartial<Settings> | unknown): Settings | null =>
  parseSettings(mergeSettings(current, patch))

/**
 * 예전에 저장한 값(1~8)을 지금 모양으로. 틀린 필드만 기본값이나 범위 안의 값이 되고 나머지는 남는다.
 * 설정이 아니면 null
 */
export function salvageSettings(old: unknown): Settings | null {
  if (!isObject(old) || ![1, 2, 3, 4, 5, 6, 7, DEFAULT_SETTINGS.version].includes(old['version'] as never)) return null
  const merged = mergeSettings(DEFAULT_SETTINGS, { ...old, version: DEFAULT_SETTINGS.version })
  return shape(merged, DEFAULT_SETTINGS, '', true) as Settings
}

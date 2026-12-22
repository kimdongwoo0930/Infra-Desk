// 설정만 다시 켜도 남는다
import { DEFAULT_SETTINGS, type DeepPartial, type Settings } from '../../../shared/models'
import { channel } from './store'

const STORAGE_KEY = 'infradesk.settings'
const BACKUP_KEY = 'infradesk.settings.backup'

/** 값이 몇 가지로 정해진 항목 */
const choices: Record<string, readonly unknown[]> = {
  version: [DEFAULT_SETTINGS.version],
  'general.theme': ['dark', 'light', null],
  'files.onSameName': ['ask', 'overwrite', 'skip', 'rename']
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** 기본값과 같은 모양인지 확인한다 */
function matches(value: unknown, template: unknown, path: string): boolean {
  const allowed = choices[path]
  if (allowed) return allowed.includes(value)
  if (isObject(template)) {
    return (
      isObject(value) &&
      Object.entries(template).every(([key, child]) =>
        matches(value[key], child, path ? `${path}.${key}` : key)
      )
    )
  }
  if (typeof template === 'number') return typeof value === 'number' && Number.isFinite(value) && value > 0
  return typeof value === typeof template
}

const isSettings = (value: unknown): value is Settings => matches(value, DEFAULT_SETTINGS, '')

/** 1 → 2: 패널 폭이 생겼다 */
function migrate(old: unknown): Settings | null {
  if (!isObject(old) || old['version'] !== 1) return null
  const next: unknown = merge(DEFAULT_SETTINGS, { ...old, version: DEFAULT_SETTINGS.version })
  return isSettings(next) ? next : null
}

function load(): Settings {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw === null) return structuredClone(DEFAULT_SETTINGS)
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isSettings(parsed)) return parsed
    const migrated = migrate(parsed)
    if (migrated) {
      // 형식을 바꾸기 전 값을 남기고 바꾼다
      localStorage.setItem(BACKUP_KEY, raw)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated))
      return migrated
    }
  } catch {
    // 아래에서 기본값으로 시작한다
  }
  // 덮어쓰기 전에 읽지 못한 값을 남겨 둔다
  localStorage.setItem(BACKUP_KEY, raw)
  return structuredClone(DEFAULT_SETTINGS)
}

function merge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (key in base) result[key] = merge(result[key], value)
  }
  return result as T
}

let current = load()
export const settingsChannel = channel(() => current)
export const getSettings = (): Settings => current

export function updateSettings(patch: DeepPartial<Settings>): Settings {
  const next = merge(current, patch)
  if (isSettings(next)) {
    current = next
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
    settingsChannel.emit()
  }
  return structuredClone(current)
}

export function resetSettings(): void {
  localStorage.removeItem(STORAGE_KEY)
  current = structuredClone(DEFAULT_SETTINGS)
  settingsChannel.emit()
}

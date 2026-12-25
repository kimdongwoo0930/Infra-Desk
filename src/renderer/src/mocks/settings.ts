// 설정만 다시 켜도 남는다
import { type DeepPartial, type Settings } from '../../../shared/models'
import { applyPatch, parseSettings, salvageSettings } from '../../../shared/rules/settings'
import { channel } from './store'
import { DEFAULT_SETTINGS } from '../../../shared/config/settings'

const STORAGE_KEY = 'infradesk.settings'
const BACKUP_KEY = 'infradesk.settings.backup'

function load(): Settings {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw === null) return structuredClone(DEFAULT_SETTINGS)
  try {
    const parsed: unknown = JSON.parse(raw)
    const current = parseSettings(parsed)
    if (current) return current
    const migrated = salvageSettings(parsed)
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

let current = load()
export const settingsChannel = channel(() => current)
export const getSettings = (): Settings => current

export function updateSettings(patch: DeepPartial<Settings>): Settings {
  const next = applyPatch(current, patch)
  if (next) {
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

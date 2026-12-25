// 파일과 IPC에서 온 값을 읽는 작은 도구
import { isRecord, type Raw } from './jsonDoc'
import { textMaxChars } from '../../shared/config/limits'

/** 비어 있지 않은 글. 아니면 null */
export const text = (value: unknown, max = textMaxChars): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : null

/** 0 이상의 정수 */
export const whole = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/** 모든 항목이 맞고 id가 겹치지 않아야 한다 */
export function list<T extends { id: string }>(value: unknown, parse: (raw: Raw) => T | null): T[] | null {
  if (!Array.isArray(value)) return null
  const items: T[] = []
  const ids = new Set<string>()
  for (const raw of value) {
    const item = isRecord(raw) ? parse(raw) : null
    if (!item || ids.has(item.id)) return null
    ids.add(item.id)
    items.push(item)
  }
  return items
}

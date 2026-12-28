// screen.json: 고른 서버와 탭. 화면이 보낸 것과 파일에서 읽은 것을 같은 규칙으로 거른다
import { join } from 'node:path'
import type { ScreenLayout, ServerLayout } from '../../shared/models/screen'
import { fileTabsMax, idMaxChars } from '../../shared/config/limits'
import { fileTabPath } from '../../shared/rules/fileTab'
import { terminalsMax } from '../config/terminal'
import { isRecord, JsonDoc, type Raw, type Report, type WriteText } from './jsonDoc'
import { Queue } from './queue'

/** 파일 탭 말고 되살릴 수 있는 탭. 아직 없는 기능의 탭은 적지 않는다 */
export const SCREEN_TAB = /^(terminal-[1-9]\d{0,5}|edit)$/
/** 터미널 전부와 편집 하나와 파일 전부 */
const TABS_MAX = terminalsMax + 1 + fileTabsMax
const SERVERS_MAX = 1000

const isKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= idMaxChars && value !== '__proto__'

const empty = (): ScreenLayout => ({ view: null, servers: {} })

export function parseLayout(raw: unknown): ScreenLayout | null {
  if (!isRecord(raw) || !isRecord(raw['servers'])) return null
  const servers: Record<string, ServerLayout> = {}
  for (const [id, entry] of Object.entries(raw['servers']).slice(0, SERVERS_MAX)) {
    if (!isKey(id) || !isRecord(entry) || !Array.isArray(entry['tabs'])) continue
    let files = 0
    const tabs = [...new Set(entry['tabs'].filter((tab): tab is string => typeof tab === 'string' && (SCREEN_TAB.test(tab) || fileTabPath(tab) !== undefined)))]
      .filter((tab) => fileTabPath(tab) === undefined || ++files <= fileTabsMax)
      .slice(0, TABS_MAX)
    const active = entry['active']
    servers[id] = { tabs, active: typeof active === 'string' && tabs.includes(active) ? active : 'overview' }
  }
  const view = raw['view']
  return { view: isKey(view) ? view : null, servers }
}

export function createScreenData(dir: string, report: Report, write?: WriteText) {
  const doc = new JsonDoc<ScreenLayout>({
    path: join(dir, 'screen.json'),
    version: 1,
    parse: (raw: Raw) => parseLayout(raw),
    serialize: (data) => data,
    fallback: empty,
    write
  })
  doc.load(report)
  const queue = new Queue()
  let now = doc.data

  const save = (next: ScreenLayout): Promise<void> => {
    if (JSON.stringify(next) === JSON.stringify(now)) return queue.idle()
    now = next
    return queue.run(() => doc.save(next).catch(() => {}))
  }

  return {
    get: (): ScreenLayout => structuredClone(now),
    save,
    clear: (): Promise<void> => save(empty()),
    get busy(): boolean {
      return queue.busy
    },
    idle: (): Promise<void> => queue.idle()
  }
}

export type ScreenStore = ReturnType<typeof createScreenData>

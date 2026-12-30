// screen.json: 고른 서버와 탭, 파일 트리의 모양. 화면이 보낸 것과 파일에서 읽은 것을 같은 규칙으로 거른다
import { join } from 'node:path'
import type { ScreenLayout, ServerLayout, TreeLayout } from '../../shared/models/screen'
import { fileTabsMax, idMaxChars, openingMax, treeExpandedMax } from '../../shared/config/limits'
import { fileTabPath } from '../../shared/rules/fileTab'
import { isCleanPath } from '../../shared/rules/path'
import { screenWriteDelayMs } from '../config/app'
import { terminalsMax } from '../config/terminal'
import { isRecord, JsonDoc, type Raw, type Report, type WriteText } from './jsonDoc'
import { Queue } from './queue'

/** 파일 탭 말고 되살릴 수 있는 탭. 아직 없는 기능의 탭은 적지 않는다 */
export const SCREEN_TAB = /^(terminal-[1-9]\d{0,5}|edit|monitoring)$/
/** 터미널 전부와 편집, 모니터링 하나씩과 파일 전부 */
const TABS_MAX = terminalsMax + 2 + fileTabsMax
const SERVERS_MAX = 1000

const isKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= idMaxChars && value !== '__proto__'

/** 서버 id와 경로를 이은 것 */
const isOpeningKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 8192

const parseOpening = (raw: Raw): { files: string[] } => ({ files: Array.isArray(raw['files']) ? raw['files'].filter(isOpeningKey).slice(0, openingMax) : [] })

const empty = (): ScreenLayout => ({ view: null, servers: {} })

function parseTree(raw: unknown): TreeLayout | undefined {
  if (!isRecord(raw) || !isCleanPath(raw['root'])) return
  const expanded = Array.isArray(raw['expanded']) ? [...new Set(raw['expanded'].filter(isCleanPath))].slice(0, treeExpandedMax) : []
  return { root: raw['root'], expanded, selected: isCleanPath(raw['selected']) ? raw['selected'] : null }
}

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
    const tree = parseTree(entry['tree'])
    servers[id] = { tabs, active: typeof active === 'string' && tabs.includes(active) ? active : 'overview', ...(tree && { tree }) }
  }
  const view = raw['view']
  const range = raw['monitoringRange']
  return { view: isKey(view) ? view : null, servers, ...((range === '24h' || range === '7d') && { monitoringRange: range }) }
}

/** screen.json의 내용. markTold는 화면이 보내는 모양에 들지 않는다 */
type Saved = ScreenLayout & { /** '"인터넷에서 받음" 표시를 붙였어요'를 알렸다 */ markTold?: true }

export function createScreenData(dir: string, report: Report, write?: WriteText, delayMs = screenWriteDelayMs) {
  const doc = new JsonDoc<Saved>({
    path: join(dir, 'screen.json'),
    version: 1,
    parse: (raw: Raw) => {
      const layout = parseLayout(raw)
      return layout && { ...layout, ...(raw['markTold'] === true && { markTold: true as const }) }
    },
    serialize: (data) => data,
    fallback: empty,
    write
  })
  doc.load(report)
  const queue = new Queue()
  let now = doc.data

  /** 적을 차례를 기다리는 중 */
  let timer: NodeJS.Timeout | undefined

  /** 기다리던 것을 지금 적는다 */
  function flush(): void {
    if (!timer) return
    clearTimeout(timer)
    timer = undefined
    void queue.run(() => doc.save(now).catch(() => {}))
  }

  /** 폴더를 펼칠 때마다 쓰지 않게 잠깐 모아서 적는다. 앱을 끌 때는 idle()이 바로 적는다 */
  function save(layout: ScreenLayout): void {
    // 화면의 모양을 바꾸거나 비워도 알린 것은 남는다
    const next: Saved = { ...layout, ...(now.markTold && { markTold: true as const }) }
    if (JSON.stringify(next) === JSON.stringify(now)) return
    now = next
    timer ??= setTimeout(flush, delayMs)
  }

  // 파일을 그리기 시작하며 적고, 살아 있으면 지운다. 남아 있으면 여는 중에 화면이 멈췄거나 죽었을 수 있다
  const marks = new JsonDoc<{ files: string[] }>({
    path: join(dir, 'opening.json'),
    version: 1,
    parse: parseOpening,
    serialize: (data) => data,
    fallback: () => ({ files: [] }),
    write
  })
  marks.load(report)
  let opening = marks.data.files

  function mark(key: unknown, on: unknown): void {
    if (!isOpeningKey(key) || typeof on !== 'boolean' || opening.includes(key) === on) return
    opening = on ? [...opening, key].slice(-openingMax) : opening.filter((other) => other !== key)
    // 곧 멈출 수 있어서 모으지 않고 바로 적는다
    const next = { files: opening }
    void queue.run(() => marks.save(next).catch(() => {}))
  }

  const idle = (): Promise<void> => {
    flush()
    return queue.idle()
  }

  /** 처음이면 true. 알렸다고 바로 적는다 */
  function claimMarkNotice(): boolean {
    if (now.markTold) return false
    now = { ...now, markTold: true }
    timer ??= setTimeout(flush, delayMs)
    flush()
    return true
  }

  return {
    get: (): ScreenLayout => {
      const { markTold: _told, ...layout } = now
      return structuredClone(layout)
    },
    save,
    claimMarkNotice,
    mark,
    opening: (): string[] => [...opening],
    clear: (): Promise<void> => {
      save(empty())
      return idle()
    },
    get busy(): boolean {
      return timer !== undefined || queue.busy
    },
    idle
  }
}

export type ScreenStore = ReturnType<typeof createScreenData>

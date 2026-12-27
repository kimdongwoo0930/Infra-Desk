// terminal.json: 이 설치의 난수, tmux 세션을 만든 서버, 아직 끝내지 못한 세션, 열려 있는 터미널 탭. 화면의 글과 친 것은 적지 않는다
import { join } from 'node:path'
import { newPcId, PC_ID, SESSION_NAME } from '../commands/terminal/tmux'
import { isRecord, JsonDoc, type Raw, type Report, type WriteText } from './jsonDoc'
import { Queue } from './queue'
import { idMaxChars } from '../../shared/config/limits'
import { terminalsMax } from '../config/terminal'
import { terminalTabNoMax } from '../../shared/config/terminal'

/** 열려 있는 터미널 탭 하나. session이 없으면 일반 셸 */
export interface SavedTab {
  no: number
  session?: string
}

export interface TerminalData {
  /** 아직 만들지 않았으면 빈 글 */
  pc: string
  /**
   * made: 이 PC가 세션을 만든 적이 있고 남은 것이 없다고 확인되지 않았다.
   * end: 끝내야 하는데 끝난 것을 확인하지 못한 세션. tabs: 열려 있는 탭(차례대로)
   */
  servers: Record<string, ServerEntry>
}

interface ServerEntry {
  made?: true
  end: string[]
  tabs?: SavedTab[]
}

const isEmpty = ({ end, made, tabs }: ServerEntry): boolean => !end.length && !made && !tabs?.length

export const isTabNo = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= terminalTabNoMax

/** 모양이 틀린 것, 겹치는 번호, 상한을 넘는 것은 버린다. 세션 이름이 이상한 탭은 되살리지 않는다 */
function parseTabs(value: unknown, room: number): SavedTab[] {
  if (!Array.isArray(value)) return []
  const tabs: SavedTab[] = []
  for (const tab of value) {
    if (tabs.length >= room) break
    if (!isRecord(tab) || !isTabNo(tab['no']) || tabs.some((t) => t.no === tab['no'])) continue
    const session = tab['session']
    if (session === undefined) tabs.push({ no: tab['no'] })
    else if (typeof session === 'string' && SESSION_NAME.test(session)) tabs.push({ no: tab['no'], session })
  }
  return tabs
}

function parse(raw: Raw): TerminalData | null {
  const { pc, servers } = raw
  if (typeof pc !== 'string' || (pc !== '' && !PC_ID.test(pc)) || !isRecord(servers)) return null
  const kept: TerminalData['servers'] = {}
  let room = terminalsMax
  for (const [id, entry] of Object.entries(servers)) {
    if (id.length > idMaxChars || id === '__proto__' || !isRecord(entry) || !Array.isArray(entry['end'])) continue
    // 파일의 이름은 명령에 들어간다
    const end = entry['end'].filter((name): name is string => typeof name === 'string' && SESSION_NAME.test(name))
    const made = entry['made'] === true
    const tabs = parseTabs(entry['tabs'], room)
    room -= tabs.length
    const read: ServerEntry = { end, ...(made && { made }), ...(tabs.length && { tabs }) }
    if (!isEmpty(read)) kept[id] = read
  }
  return { pc, servers: kept }
}

export function createTerminalData(dir: string, report: Report, write?: WriteText) {
  const doc = new JsonDoc<TerminalData>({
    path: join(dir, 'terminal.json'),
    version: 1,
    parse,
    serialize: (data) => data,
    fallback: () => ({ pc: '', servers: {} }),
    write
  })
  doc.load(report)
  const queue = new Queue()
  /** 저장하지 못해도 켜 둔 동안은 기억한다 */
  let now = doc.data

  const change = (edit: (next: TerminalData) => boolean): Promise<void> => {
    const next = structuredClone(now)
    if (!edit(next)) return queue.idle()
    now = next
    return queue.run(() => doc.save(next).catch(() => {}))
  }

  return {
    pcId(): string {
      if (!now.pc) void change((next) => Boolean((next.pc = newPcId())))
      return now.pc
    },
    pendingEnds: (serverId: string): string[] => [...(now.servers[serverId]?.end ?? [])],
    addPendingEnd: (serverId: string, session: string): Promise<void> =>
      change((next) => {
        const end = (next.servers[serverId] ??= { end: [] }).end
        if (end.includes(session)) return false
        end.push(session)
        return true
      }),
    donePendingEnds: (serverId: string, sessions: readonly string[]): Promise<void> =>
      change((next) => {
        const entry = next.servers[serverId]
        if (!entry) return false
        entry.end = entry.end.filter((name) => !sessions.includes(name))
        if (isEmpty(entry)) delete next.servers[serverId]
        return true
      }),
    made: (serverId: string): boolean => now.servers[serverId]?.made === true,
    markMade: (serverId: string): Promise<void> =>
      change((next) => {
        const entry = (next.servers[serverId] ??= { end: [] })
        if (entry.made) return false
        entry.made = true
        return true
      }),
    /** 그 서버에 남은 우리 세션이 없다 */
    clearMade: (serverId: string): Promise<void> =>
      change((next) => {
        const entry = next.servers[serverId]
        if (!entry?.made) return false
        delete entry.made
        if (isEmpty(entry)) delete next.servers[serverId]
        return true
      }),
    tabs: (serverId: string): SavedTab[] => (now.servers[serverId]?.tabs ?? []).map((tab) => ({ ...tab })),
    tabServers: (): string[] => Object.keys(now.servers).filter((id) => now.servers[id]!.tabs?.length),
    /** 이 세션을 쥔 탭이 적혀 있다. 다시 연결하기 전의 탭도 */
    savedSession: (session: string): boolean => Object.values(now.servers).some((entry) => entry.tabs?.some((tab) => tab.session === session)),
    saveTab: (serverId: string, tab: SavedTab): Promise<void> =>
      change((next) => {
        const tabs = next.servers[serverId]?.tabs ?? []
        const at = tabs.findIndex((t) => t.no === tab.no)
        if (at >= 0 && tabs[at]!.session === tab.session) return false
        const total = Object.values(next.servers).reduce((sum, entry) => sum + (entry.tabs?.length ?? 0), 0)
        if (at < 0 && total >= terminalsMax) return false
        if (at >= 0) tabs[at] = { ...tab }
        else tabs.push({ ...tab })
        ;(next.servers[serverId] ??= { end: [] }).tabs = tabs
        return true
      }),
    dropTab: (serverId: string, no: number): Promise<void> =>
      change((next) => {
        const entry = next.servers[serverId]
        const at = entry?.tabs?.findIndex((t) => t.no === no) ?? -1
        if (!entry?.tabs || at < 0) return false
        entry.tabs.splice(at, 1)
        if (!entry.tabs.length) delete entry.tabs
        if (isEmpty(entry)) delete next.servers[serverId]
        return true
      }),
    clearTabs: (): Promise<void> =>
      change((next) => {
        let cleared = false
        for (const [id, entry] of Object.entries(next.servers)) {
          if (!entry.tabs) continue
          delete entry.tabs
          cleared = true
          if (isEmpty(entry)) delete next.servers[id]
        }
        return cleared
      }),
    /** 목록에 없는 서버의 것은 지운다 */
    keepServers: (ids: readonly string[]): Promise<void> =>
      change((next) => {
        const gone = Object.keys(next.servers).filter((id) => !ids.includes(id))
        for (const id of gone) delete next.servers[id]
        return gone.length > 0
      }),
    get busy(): boolean {
      return queue.busy
    },
    idle: (): Promise<void> => queue.idle()
  }
}

export type TerminalStore = ReturnType<typeof createTerminalData>

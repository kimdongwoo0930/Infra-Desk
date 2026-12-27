// terminal.json: 이 설치의 난수, tmux 세션을 만든 서버, 아직 끝내지 못한 세션. 서버마다 칸을 둬서 뒤에 "열려 있던 탭"을 더할 수 있다
import { join } from 'node:path'
import { newPcId, PC_ID, SESSION_NAME } from '../commands/terminal/tmux'
import { isRecord, JsonDoc, type Raw, type Report, type WriteText } from './jsonDoc'
import { Queue } from './queue'
import { idMaxChars } from '../../shared/config/limits'

export interface TerminalData {
  /** 아직 만들지 않았으면 빈 글 */
  pc: string
  /**
   * made: 이 PC가 세션을 만든 적이 있고 남은 것이 없다고 확인되지 않았다.
   * end: 끝내야 하는데 끝난 것을 확인하지 못한 세션
   */
  servers: Record<string, { made?: true; end: string[] }>
}

function parse(raw: Raw): TerminalData | null {
  const { pc, servers } = raw
  if (typeof pc !== 'string' || (pc !== '' && !PC_ID.test(pc)) || !isRecord(servers)) return null
  const kept: TerminalData['servers'] = {}
  for (const [id, entry] of Object.entries(servers)) {
    if (id.length > idMaxChars || id === '__proto__' || !isRecord(entry) || !Array.isArray(entry['end'])) continue
    // 파일의 이름은 명령에 들어간다
    const end = entry['end'].filter((name): name is string => typeof name === 'string' && SESSION_NAME.test(name))
    const made = entry['made'] === true
    if (end.length || made) kept[id] = { end, ...(made && { made }) }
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
        if (!entry.end.length && !entry.made) delete next.servers[serverId]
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
        if (!entry.end.length) delete next.servers[serverId]
        return true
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

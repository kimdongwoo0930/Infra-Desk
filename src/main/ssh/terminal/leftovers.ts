// 서버에 남은 tmux 세션. 조회 연결이 연결되면: 적어 둔 것을 끝내고, 오래 조용한 셸은 끝내고, 돌고 있는 것은 알린다.
// 세션 이름은 여기 두고 화면에는 번호만 준다. Electron을 가져오지 않는다
import { randomUUID } from 'node:crypto'
import type { Server } from '../../../shared/models/server'
import type { LeftoverNotice } from '../../../shared/models/terminal'
import { hourMs } from '../../../shared/config/time'
import { runCommand, type Target } from '../../commands/run'
import { cleanupCommand, endCommand, endedSessions, LEFTOVER_LIST, parseLeftovers, sortLeftovers } from '../../commands/terminal/tmux'
import { leftoverOutputMaxBytes, leftoverPanesMax, leftoverProcessesMax, leftoverProgramMaxChars, tmuxEndBatch } from '../../config/terminal'
import type { DataService } from '../../store/dataService'
import type { VerifiedConnection } from '../connection/client'
import type { Recorder } from '../../log/record'
import type { Terminals } from './terminals'

export interface LeftoversOptions {
  data: DataService
  log: Recorder
  terminals: Pick<Terminals, 'inUse' | 'endLeftovers' | 'hasTabs'>
  /** 그 서버의 조회 연결. 없으면 undefined */
  connection: (serverId: string) => VerifiedConnection | undefined
  /** tmux 기능과 설정이 모두 켜져 있는지 */
  tmux: () => boolean
  changed: (notices: LeftoverNotice[]) => void
  /** 시험용. 없으면 설정의 시간 */
  quietMs?: number
}

interface Notice {
  id: string
  serverId: string
  sessions: { key: string; session: string; program: string }[]
  lastOutputAt: number
}

export function createLeftovers({ data, log, terminals, connection: connectionOf, tmux, changed, quietMs }: LeftoversOptions) {
  const notices = new Map<string, Notice>()
  /** 앱을 켠 뒤 서버마다 한 번만 알린다 */
  const told = new Set<string>()
  const running = new Set<string>()

  const target = (connection: VerifiedConnection, server: Server): Target => ({ connection, server: { id: server.id, name: server.name }, log })
  const signal = (): AbortSignal => new AbortController().signal

  const list = (): LeftoverNotice[] =>
    [...notices.values()].map(({ id, serverId, sessions, lastOutputAt }) => ({
      id,
      serverId,
      keys: sessions.map((s) => s.key),
      programs: sessions.map((s) => s.program),
      lastOutputAt
    }))

  async function clean(connection: VerifiedConnection, server: Server): Promise<void> {
    // 적어 둔 것은 기능이나 설정이 꺼져 있어도 끝낸다
    await terminals.endLeftovers(connection, server)
    if (!tmux() || !data.terminal.made(server.id)) return
    const result = await runCommand(target(connection, server), LEFTOVER_LIST, { signal: signal(), maxBytes: leftoverOutputMaxBytes })
    const found = result.ok ? parseLeftovers(result.stdout, { panes: leftoverPanesMax, processes: leftoverProcessesMax }) : undefined
    if (!found) return
    const sorted = sortLeftovers(found, {
      pc: data.terminal.pcId(),
      held: terminals.inUse,
      quietSec: (quietMs ?? data.settings.get().terminal.cleanupHours * hourMs) / 1000,
      nameMax: leftoverProgramMaxChars
    })
    let ended = 0
    const quiet = sorted.end.filter((session) => !terminals.inUse(session)).slice(0, tmuxEndBatch)
    if (quiet.length) {
      const done = await runCommand(target(connection, server), cleanupCommand(quiet), { signal: signal() })
      if (done.ok) ended = endedSessions(done.stdout, quiet).length
    }
    // 여는 중인 탭의 세션은 아직 표시가 없어 세지 않는다. 탭이 없을 때만 지운다
    if (sorted.ours - ended === 0 && !data.terminal.pendingEnds(server.id).length && !terminals.hasTabs(server.id)) await data.terminal.clearMade(server.id)

    if (!sorted.running.length || told.has(server.id) || !data.servers.get(server.id)) return
    told.add(server.id)
    const id = randomUUID()
    notices.set(id, {
      id,
      serverId: server.id,
      sessions: sorted.running.slice(0, tmuxEndBatch).map(({ session, program }) => ({ key: randomUUID(), session, program })),
      lastOutputAt: Date.now() - sorted.running[0]!.quietSec * 1000
    })
    changed(list())
  }

  /** 알림에서 하나를 뺀다. 남은 것이 없으면 알림도 */
  function forget(noticeId: string): void {
    if (notices.delete(noticeId)) changed(list())
  }

  return {
    list,

    async connected(serverId: string, connection: VerifiedConnection): Promise<void> {
      const server = data.servers.get(serverId)
      if (!server || running.has(serverId)) return
      running.add(serverId)
      try {
        await clean(connection, server)
      } finally {
        running.delete(serverId)
      }
    },

    /** [열기]: 그 번호의 세션 이름. 한 번만 쓴다. 이 모듈이 알려 준 번호만 받는다 */
    /** 그 번호의 세션. 알림은 그대로다 */
    find(serverId: string, key: string): string | undefined {
      for (const notice of notices.values()) {
        const found = notice.serverId === serverId ? notice.sessions.find((s) => s.key === key) : undefined
        if (found) return found.session
      }
      return undefined
    },

    /** 알림에서 빼고 돌려준다. 그 세션의 탭을 만든 뒤에 부른다 */
    take(serverId: string, key: string): string | undefined {
      for (const notice of notices.values()) {
        const at = notice.serverId === serverId ? notice.sessions.findIndex((s) => s.key === key) : -1
        if (at < 0) continue
        const [{ session }] = notice.sessions.splice(at, 1) as [Notice['sessions'][number]]
        if (!notice.sessions.length) forget(notice.id)
        else changed(list())
        return session
      }
      return undefined
    },

    /** [끝내기]. 끝난 것을 확인하지 못했으면 false (다음에 연결할 때 끝낸다) */
    async end(noticeId: string): Promise<boolean> {
      const notice = notices.get(noticeId)
      if (!notice) return false
      forget(noticeId)
      const sessions = notice.sessions.map((s) => s.session).filter((session) => !terminals.inUse(session))
      if (!sessions.length) return true
      await Promise.all(sessions.map((session) => data.terminal.addPendingEnd(notice.serverId, session)))
      const server = data.servers.get(notice.serverId)
      const connection = connectionOf(notice.serverId)
      if (!server || !connection) return false
      const result = await runCommand(target(connection, server), endCommand(sessions, 'user'), { signal: signal() })
      const done = result.ok ? endedSessions(result.stdout, sessions) : []
      await data.terminal.donePendingEnds(notice.serverId, done)
      return done.length === sessions.length
    },

    /** 서버 목록이 바뀐 뒤 */
    serversChanged(): void {
      const gone = [...notices.values()].filter((notice) => !data.servers.get(notice.serverId))
      for (const notice of gone) notices.delete(notice.id)
      if (gone.length) changed(list())
    }
  }
}

export type LeftoverCleanup = ReturnType<typeof createLeftovers>

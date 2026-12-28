// 서버마다 터미널 전용 연결. 조회 연결과 따로고, 탭들이 하나를 같이 쓰며 탭마다 셸 채널을 연다.
// 서버가 채널을 더 받지 않으면 연결을 하나 더 맺는다. 그 서버의 터미널이 다 닫히면 연결도 닫는다
import type { ClientChannel } from 'ssh2'
import type { Server } from '../../../shared/models/server'
import type { ServerStatus } from '../../../shared/models/status'
import { distrusted, sameLogin } from '../check/draft'
import type { VerifiedConnection } from '../connection/client'
import type { Connected } from '../pool/userConnect'

export interface Link {
  connection: VerifiedConnection
  /** 연결한 때의 서버 */
  server: Server
  shells: number
  /** 채널을 더 받지 않았다. 하나가 닫히면 풀린다 */
  full: boolean
  dead: boolean
}

export type Opened =
  | { ok: true; channel: ClientChannel; link: Link }
  | { ok: false; reason: 'connect'; status?: ServerStatus }
  | { ok: false; reason: 'refused' | 'cancelled' }

/** 셸 채널을 연다. undefined는 연결을 하나 더 맺어 볼 것, null은 맺어도 같은 것 */
export type Shell = (connection: VerifiedConnection) => Promise<ClientChannel | null | undefined>

interface Group {
  links: Link[]
  /** 이 서버의 터미널 수 */
  users: number
  /** 셸은 한 번에 하나씩 연다. 그래야 로그인이 한 번이고, 채널이 꽉 찬 것을 정확히 안다 */
  queue: Promise<unknown>
  cancel: AbortController
  /** 지금까지 받은 열기의 수 */
  asked: number
  /** 연결에 실패하면, 그때 이미 기다리던 열기에는 같은 답을 준다. 로그인과 agent의 승인 창을 거듭하지 않게 */
  failed?: { upTo: number; result: Opened }
}

export function createLinks({ connect, lost }: {
  connect: (server: Server, signal: AbortSignal) => Promise<Connected>
  /** 연결이 끊겼다(우리가 닫은 것은 아니다) */
  lost: (link: Link) => void
}) {
  const groups = new Map<string, Group>()

  function drop(group: Group, link: Link): void {
    link.dead = true
    group.links = group.links.filter((other) => other !== link)
    link.connection.close()
  }

  /** 채널 없는 연결은 하나만 둔다 */
  function prune(group: Group): void {
    for (const link of group.links.filter((l) => l.shells === 0)) if (group.links.length > 1) drop(group, link)
  }

  async function open(group: Group, turn: number, server: Server, shell: Shell): Promise<Opened> {
    const { signal } = group.cancel
    for (;;) {
      if (signal.aborted) return { ok: false, reason: 'cancelled' }
      let link = group.links.find((l) => !l.full && sameLogin(l.server, server) && !distrusted(l.connection, server))
      if (!link) {
        if (group.failed && turn <= group.failed.upTo) return group.failed.result
        const made = await connect(server, signal)
        if (signal.aborted) {
          if (made.ok) made.connection.close()
          return { ok: false, reason: 'cancelled' }
        }
        if (!made.ok) {
          const result: Opened = { ok: false, reason: 'connect', status: made.status }
          group.failed = { upTo: group.asked, result }
          return result
        }
        const mine: Link = { connection: made.connection, server, shells: 0, full: false, dead: false }
        link = mine
        group.links.push(mine)
        mine.connection.onClose(() => {
          if (mine.dead) return
          drop(group, mine)
          lost(mine)
        })
      }
      const channel = await shell(link.connection)
      if (signal.aborted) {
        channel?.close()
        return { ok: false, reason: 'cancelled' }
      }
      if (channel) {
        const used = link
        used.shells++
        channel.once('close', () => {
          used.shells--
          used.full = false
          prune(group)
        })
        prune(group)
        return { ok: true, channel, link }
      }
      // 셸이 하나도 없는 연결에서 거절당하면 연결을 더 맺어도 같다
      if (channel === null || link.dead || link.shells === 0) {
        if (!link.dead && link.shells === 0) drop(group, link)
        return { ok: false, reason: 'refused' }
      }
      link.full = true
    }
  }

  return {
    /** 그 서버의 터미널이 하나 생겼다 */
    enter(serverId: string): void {
      const group = groups.get(serverId) ?? { links: [], users: 0, queue: Promise.resolve(), cancel: new AbortController(), asked: 0 }
      group.users++
      groups.set(serverId, group)
    },
    /** 터미널이 하나 닫혔다. 마지막이면 연결을 닫고 맺던 것도 그만둔다 */
    leave(serverId: string): void {
      const group = groups.get(serverId)
      if (!group || --group.users > 0) return
      groups.delete(serverId)
      group.cancel.abort()
      for (const link of [...group.links]) drop(group, link)
    },
    open(server: Server, shell: Shell): Promise<Opened> {
      const group = groups.get(server.id)
      if (!group) return Promise.resolve({ ok: false, reason: 'cancelled' })
      const turn = ++group.asked
      const result = group.queue.then(() => open(group, turn, server, shell))
      group.queue = result.catch(() => undefined)
      return result
    },
    /** 새 지문을 믿었다. 옛 지문의 서버에 맺은 연결은 셸까지 끊긴 것으로 한다 */
    distrust(server: Server): void {
      const group = groups.get(server.id)
      for (const link of group?.links.filter((l) => distrusted(l.connection, server)) ?? []) {
        drop(group!, link)
        lost(link)
      }
    },
    /** 살아 있는지 바로 본다. 답이 없으면 끊긴 것으로 알린다 */
    probe(timeoutMs: number): void {
      for (const group of groups.values()) for (const link of group.links) link.connection.probe(timeoutMs)
    },
    count: (serverId: string): number => groups.get(serverId)?.links.length ?? 0,
    /** 살아 있는 연결 하나 */
    connection: (serverId: string): VerifiedConnection | undefined => groups.get(serverId)?.links.find((l) => !l.dead)?.connection
  }
}

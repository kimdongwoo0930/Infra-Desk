// 서버마다 파일 전용 연결 하나. 조회·터미널 연결과 따로다. 처음 필요할 때 맺고, 동시에 여러 요청이 와도 로그인은 한 번.
// 한동안 쓰지 않으면 닫는다. 실패해도 스스로 다시 하지 않는다. 다음 요청이 있어야 다시 맺는다.
// SFTP가 망가지거나 답이 끊기면 채널만이 아니라 연결을 끊는다. 채널만 닫으면 서버가 계속 보내는 것이 메모리에 쌓인다
import type { Server } from '../../../shared/models/server'
import { distrusted, sameLogin } from '../check/draft'
import { SFTP_NOISE, type SftpChannel, type VerifiedConnection } from '../connection/client'
import type { Connected } from '../pool/userConnect'
import { FileError } from './list'
import { createSession, type Session } from './session'

export interface FileLinksOptions {
  connect: (server: Server, signal: AbortSignal) => Promise<Connected>
  idleMs: () => number
  openMs: number
  requestMs: number
  /** 깨어난 뒤 연결이 살아 있는지 살피는 시간 */
  probeMs: number
  /** 연결을 맺지 못했을 때의 까닭. 없으면 'failed' */
  unreachable?: 'disconnected'
}

interface Link {
  server: Server
  cancel: AbortController
  connection?: VerifiedConnection
  opening?: Promise<Session>
  session?: Session
  /** 지금 이 연결을 쓰는 요청 수 */
  active: number
  idle?: NodeJS.Timeout
  /** 같은 연결에 더 연 SFTP 채널 */
  extras: Set<Session>
  /** 우리가 닫은 것이 아니라 끊겼다 */
  lost?: true
}

/** 서버가 SFTP를 주지 않는다고 ssh2가 만드는 글 */
const NO_SFTP = /Unable to start subsystem|establishing SFTP session|SFTP session termination/

/** 이 연결을 server에 그대로 쓸 수 있는지 */
const fits = (link: Link, server: Server): boolean => sameLogin(link.server, server) && !(link.connection && distrusted(link.connection, server))

export function createFileLinks({ connect, idleMs, openMs, requestMs, probeMs, unreachable }: FileLinksOptions) {
  const links = new Map<string, Link>()

  function close(link: Link): void {
    if (links.get(link.server.id) === link) links.delete(link.server.id)
    clearTimeout(link.idle)
    link.cancel.abort()
    link.session?.drop()
    for (const extra of link.extras) extra.drop()
    link.connection?.close()
  }

  function lose(link: Link): void {
    if (links.get(link.server.id) === link) link.lost = true
    close(link)
  }

  async function channelOn(link: Link, connection: VerifiedConnection): Promise<SftpChannel> {
    let timer: NodeJS.Timeout | undefined
    let stop = (): void => {}
    try {
      return await new Promise<SftpChannel>((resolve, reject) => {
        stop = () => reject(new FileError('failed'))
        timer = setTimeout(stop, openMs)
        link.cancel.signal.addEventListener('abort', stop, { once: true })
        connection.sftp().then(resolve, (error: unknown) => {
          const message = error instanceof Error ? error.message : ''
          reject(new FileError(message === SFTP_NOISE ? 'noisy' : NO_SFTP.test(message) ? 'no-sftp' : 'failed'))
        })
      })
    } finally {
      clearTimeout(timer)
      link.cancel.signal.removeEventListener('abort', stop)
    }
  }

  async function open(link: Link): Promise<Session> {
    const { signal } = link.cancel
    let { connection } = link
    if (!connection) {
      const made = await connect(link.server, signal)
      if (!made.ok || signal.aborted) {
        if (made.ok) made.connection.close()
        throw new FileError((!made.ok && unreachable) || 'failed')
      }
      connection = link.connection = made.connection
      connection.onClose(() => lose(link))
    }
    const channel = await channelOn(link, connection)
    const session = createSession(channel, { timeoutMs: requestMs, broken: (how) => (how === 'closed' ? lose(link) : close(link)) })
    if (signal.aborted) {
      session.drop()
      throw new FileError('failed')
    }
    return (link.session = session)
  }

  /** connection은 work가 도는 동안의 그 연결이다. 저장의 명령이 파일과 같은 연결로 가게 넘긴다 */
  async function use<T>(server: Server, work: (session: Session, connection: VerifiedConnection) => Promise<T>): Promise<T> {
    let link = links.get(server.id)
    if (link && !fits(link, server)) {
      close(link)
      link = undefined
    }
    if (!link) links.set(server.id, (link = { server, cancel: new AbortController(), active: 0, extras: new Set() }))
    link.active++
    clearTimeout(link.idle)
    try {
      let session: Session
      try {
        session = await (link.opening ??= open(link))
      } catch (error) {
        // 채널을 열지 못한 연결은 남기지 않는다
        close(link)
        throw error
      }
      return await work(session, link.connection!)
    } catch (error) {
      if (link.lost && error instanceof FileError && error.kind === 'failed') throw new FileError('disconnected')
      throw error
    } finally {
      const mine = link
      if (--mine.active === 0 && links.get(server.id) === mine) mine.idle = setTimeout(() => close(mine), idleMs())
    }
  }

  /** 새로 맺지 않고 쓸 수 있는 연결이 있다 */
  function isOpen(server: Server): boolean {
    const link = links.get(server.id)
    return Boolean(link?.session && !link.session.dead && fits(link, server))
  }

  return {
    use,
    isOpen,
    /**
     * 덮어쓰기와 치우기처럼 뒤따르는 일. 열려 있는 그 연결이 없으면 던지고 새로 로그인하지 않는다
     * (지웠거나 주소를 바꾼 서버에 다시 가면 안 되고, 끊긴 것은 저절로 다시 붙지 않는다)
     */
    async useOpen<T>(server: Server, work: (session: Session, connection: VerifiedConnection) => Promise<T>): Promise<T> {
      if (!isOpen(server)) throw new FileError('disconnected')
      return use(server, work)
    },
    /**
     * use()가 도는 동안 같은 연결에 SFTP 채널을 하나 더 연다(전송은 파일마다 채널이 따로다).
     * 서버가 더 주지 않으면 던지고, 연결은 그대로 둔다
     */
    async another(server: Server): Promise<Session> {
      const link = links.get(server.id)
      if (!link?.connection) throw new FileError('failed')
      const channel = await channelOn(link, link.connection)
      const session = createSession(channel, { timeoutMs: requestMs, broken: (how) => (how === 'closed' ? lose(link) : close(link)) })
      if (link.cancel.signal.aborted) {
        session.drop()
        throw new FileError('failed')
      }
      for (const old of link.extras) if (old.dead) link.extras.delete(old)
      link.extras.add(session)
      return session
    },
    /** 지워졌거나 로그인에 쓰는 것이나 믿는 지문이 바뀐 서버의 연결은 닫는다 */
    serversChanged(current: (serverId: string) => Server | undefined): void {
      for (const link of [...links.values()]) {
        const now = current(link.server.id)
        if (!now || !fits(link, now)) close(link)
      }
    },
    probe(): void {
      for (const link of links.values()) link.connection?.probe(probeMs)
    },
    closeAll(): void {
      for (const link of [...links.values()]) close(link)
    },
    count: (): number => links.size
  }
}

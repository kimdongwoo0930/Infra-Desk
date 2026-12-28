// 서버마다 하나인 관리자 통로(sudo로 띄운 sftp-server)와 sudo 비밀번호의 기억.
// 비밀번호는 main의 메모리에만 Buffer로 있고, 맞는 것이 확인된 것(sudo가 묻고 시작한 것)만 기억한다.
// 비밀번호는 마지막으로 쓴 뒤 idleMs, 받은 때부터 maxMs가 지나면(시계로 재서 잠자기 시간도 센다) 지운다. 통로는 channelIdleMs만 쉬어도 닫는다.
// 저절로 하는 확인(passive)은 쓴 것으로 세지 않는다.
// 지울 때 쓰는 중이면 통로는 그 일이 끝난 뒤에 닫는다
import type { ClientChannel } from 'ssh2'
import type { Server } from '../../../shared/models/server'
import { adminChannelIdleMs, adminIdleMs, adminMaxMs, sftpRequestTimeoutMs, sudoNoiseMaxBytes, sudoWaitMs } from '../../config/serverFiles'
import { adminScript, adminSftpScript, probeScript, rootInput, SFTP_SERVERS } from '../../commands/files/common/admin'
import { runScript, type CommandResult, type Script, type Target } from '../../commands/run'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createSession, type Session } from '../files/session'
import { launch, SudoError } from './sudo'

export interface Probe {
  uid?: number
  mac: boolean
  sudo: 'none' | 'nopass' | 'password'
  /** 이 서버의 sftp-server */
  sftpServer?: string
}

export interface AdminOptions {
  /** sudo의 이름이나 절대 경로. 시험은 늘 가짜의 절대 경로를 준다 */
  sudo: string
  log: Recorder
  /** 아래는 시험에서 작은 값을 쓴다 */
  idleMs?: number
  maxMs?: number
  channelIdleMs?: number
  waitMs?: number
  noiseMaxBytes?: number
  requestMs?: number
}

export interface RootLimits {
  signal: AbortSignal
  timeoutMs: number
  /** 그만두면 입력만 닫고 글이 치우고 끝나기를 기다린다 */
  stop?: AbortSignal
}

/** 관리자 권한으로 하는 일 하나 동안 쓰는 것 */
export interface AdminWork {
  session: Session
  /** 글 하나를 root로 돌린다. exit가 null이면 끝을 모른다. 시작하지 못했으면 SudoError */
  run(script: Script, limits: RootLimits): Promise<CommandResult>
}

interface Grant {
  bound: Bound
  password?: Buffer
  /** 마지막으로 쓴 때 (Date.now) */
  used: number
  /** 비밀번호를 받은 때 */
  unlocked?: number
  /** 통로를 마지막으로 쓴 때 */
  idleSince: number
  timer?: NodeJS.Timeout
  /** 이 통로로 하고 있는 일의 수 */
  active: number
  channel?: { connection: VerifiedConnection; opening: Promise<Session> }
  /** 통로가 쉬는 것을 재는 것 */
  rest?: NodeJS.Timeout
}

const targetOf = (server: Server, connection: VerifiedConnection, log: Recorder): Target => ({ connection, server: { id: server.id, name: server.name }, log })

export function createAdmin({ sudo, log, idleMs = adminIdleMs, maxMs = adminMaxMs, channelIdleMs = adminChannelIdleMs, waitMs = sudoWaitMs, noiseMaxBytes = sudoNoiseMaxBytes, requestMs = sftpRequestTimeoutMs }: AdminOptions) {
  // 빈 이름으로 켜지 않는다. 시험이 빠뜨리면 이 컴퓨터의 sudo가 불릴 수 있다
  if (!sudo) throw new TypeError('sudo의 이름이 필요해요')
  const grants = new Map<string, Grant>()
  /** 연결마다 한 번만 본다 */
  const probes = new WeakMap<VerifiedConnection, Promise<Probe>>()

  async function look(server: Server, connection: VerifiedConnection): Promise<Probe> {
    const ran = await runScript(targetOf(server, connection, log), probeScript(sudo), { signal: new AbortController().signal, timeoutMs: waitMs })
    if (!ran.ok || ran.exit !== 0) throw new SudoError('failed')
    const said = (key: string): string | undefined => new RegExp(`^${key} (\\S+)$`, 'm').exec(ran.stdout)?.[1]
    const uid = said('uid')
    const kind = said('sudo')
    const index = said('server')
    return {
      ...(uid && /^\d+$/.test(uid) && { uid: Number(uid) }),
      mac: said('os') === 'Darwin',
      sudo: kind === 'nopass' || kind === 'password' ? kind : 'none',
      ...(index && /^\d+$/.test(index) && { sftpServer: SFTP_SERVERS[Number(index)] })
    }
  }

  function probe(server: Server, connection: VerifiedConnection): Promise<Probe> {
    let found = probes.get(connection)
    if (!found) {
      found = look(server, connection)
      probes.set(connection, found)
      found.catch(() => probes.delete(connection))
    }
    return found
  }

  function close(grant: Grant): void {
    const { channel } = grant
    clearTimeout(grant.rest)
    grant.channel = undefined
    void channel?.opening.then(
      (session) => session.drop(),
      () => {}
    )
  }

  /** 서버마다, 저장을 확인한 파일과 그때 */
  const confirmed = new Map<string, Map<string, number>>()

  const isConfirmed = (serverId: string, path: string): boolean => {
    const at = confirmed.get(serverId)?.get(path)
    return at !== undefined && Date.now() - at < idleMs
  }

  /** 비밀번호와 확인한 것을 지우고 통로를 닫는다. 쓰는 중인 통로는 그 일이 끝나면서 닫힌다 */
  function forget(serverId: string): void {
    confirmed.delete(serverId)
    const grant = grants.get(serverId)
    if (!grant) return
    grants.delete(serverId)
    clearTimeout(grant.timer)
    grant.password?.fill(0)
    grant.password = undefined
    if (grant.active === 0) close(grant)
  }

  /** 끝나는 때. 쓰는 중에는 쉬는 시간을 세지 않지만 최대 시간은 센다 */
  const endsAt = (grant: Grant): number =>
    Math.min(grant.active === 0 ? grant.used + idleMs : Number.POSITIVE_INFINITY, grant.unlocked === undefined ? Number.POSITIVE_INFINITY : grant.unlocked + maxMs)

  const expired = (grant: Grant): boolean => Date.now() >= endsAt(grant)

  function watch(serverId: string, grant: Grant): void {
    clearTimeout(grant.timer)
    grant.timer = setTimeout(() => {
      if (grants.get(serverId) !== grant) return
      if (expired(grant)) forget(serverId)
      else watch(serverId, grant)
    }, Math.max(1, Math.min(endsAt(grant), Date.now() + idleMs) - Date.now()))
    grant.timer.unref?.()
  }

  /** 지금 쓸 수 있는 것. 낡았거나 서버가 바뀌었으면 지우고 새로 만든다 */
  function grantOf(server: Server): Grant {
    const now = boundTo(server)
    let grant = grants.get(server.id)
    if (grant && (expired(grant) || !sameBound(grant.bound, now))) {
      forget(server.id)
      grant = undefined
    }
    if (!grant) {
      grants.set(server.id, (grant = { bound: now, used: Date.now(), idleSince: Date.now(), active: 0 }))
      watch(server.id, grant)
    }
    return grant
  }

  async function start(server: Server, connection: VerifiedConnection, password: Buffer | undefined): Promise<{ session: Session; asked: boolean }> {
    const { sftpServer } = await probe(server, connection)
    if (!sftpServer) throw new SudoError('failed')
    const { value, asked } = await launch(
      { target: targetOf(server, connection, log), sudo, password, waitMs, noiseMaxBytes, script: (program, marks) => adminSftpScript(program, marks, sftpServer) },
      (channel, rest) => {
        // 우리가 말을 걸기 전이라 아무것도 없어야 한다
        if (rest.length) throw new SudoError('failed')
        return connection.sftpOver(channel)
      }
    )
    let timer: NodeJS.Timeout | undefined
    try {
      const sftp = await Promise.race([value, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new SudoError('failed')), waitMs)))])
      // 채널만 닫으면 서버가 계속 보내는 것이 쌓인다. 망가지면 연결을 끊는다(links.ts와 같다)
      return { session: createSession(sftp, { timeoutMs: requestMs, broken: () => connection.close() }), asked }
    } catch {
      connection.close()
      throw new SudoError('failed')
    } finally {
      clearTimeout(timer)
    }
  }

  /** 열려 있으면 그대로, 아니면 하나만 연다. 여럿이 함께 불러도 sudo는 한 번 */
  function channelOf(server: Server, grant: Grant, connection: VerifiedConnection, password: Buffer | undefined): Promise<Session> {
    const held = grant.channel
    if (held && held.connection === connection) {
      return held.opening.then((session) => {
        if (!session.dead) return session
        if (grant.channel === held) grant.channel = undefined
        return channelOf(server, grant, connection, password)
      })
    }
    close(grant)
    const channel = { connection, opening: start(server, connection, password).then((made) => made.session) }
    grant.channel = channel
    channel.opening.catch((error: unknown) => {
      if (grant.channel === channel) grant.channel = undefined
      // 기억한 것이 더는 맞지 않는다
      if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === grant) forget(server.id)
    })
    return channel.opening
  }

  function begin(grant: Grant): void {
    grant.active++
    clearTimeout(grant.rest)
  }

  function end(serverId: string, grant: Grant, passive = false): void {
    if (!passive) grant.used = grant.idleSince = Date.now()
    if (--grant.active > 0) return
    if (grants.get(serverId) !== grant) return close(grant)
    if (expired(grant)) return forget(serverId)
    watch(serverId, grant)
    grant.rest = setTimeout(() => close(grant), Math.max(0, grant.idleSince + channelIdleMs - Date.now()))
    grant.rest.unref?.()
  }

  function run(server: Server, connection: VerifiedConnection, password: Buffer | undefined, script: Script, { signal, timeoutMs, stop }: RootLimits): Promise<CommandResult> {
    // 시작 표시를 본 뒤에만 보낸다
    let started = ''
    /** 입력을 열어 둔다. 닫는 것으로 그만두라고 한다 */
    const open = Boolean(stop || script.stoppable)
    return launch(
      { target: targetOf(server, connection, log), sudo, password, waitMs, noiseMaxBytes, script: (program, marks) => adminScript(program, marks, ((started = marks.started), script)) },
      (channel: ClientChannel, rest: Buffer) =>
        new Promise<CommandResult>((resolve) => {
          let exit: number | null = null
          let out = Buffer.from(rest)
          let cut: NodeJS.Timeout | undefined
          const onStop = (): void => {
            channel.end()
            cut = setTimeout(onAbort, waitMs)
          }
          const finish = (code?: number | null): void => {
            clearTimeout(timer)
            clearTimeout(cut)
            stop?.removeEventListener('abort', onStop)
            signal.removeEventListener('abort', onAbort)
            resolve({ ok: true, stdout: out.toString('utf8'), exit: typeof code === 'number' ? code : exit })
          }
          const onAbort = (): void => {
            finish()
            channel.close()
          }
          const timer = setTimeout(onAbort, timeoutMs)
          signal.addEventListener('abort', onAbort, { once: true })
          channel
            .on('exit', (code: number | null) => {
              exit = code
              // 입력을 기다리던 것(cat)이 남지 않게
              if (open) channel.end()
            })
            .on('close', finish)
            // 끝의 표시만 보면 되니 뒤의 것을 남긴다
            .on('data', (data: Buffer) => (out = Buffer.concat([out, data]).subarray(-noiseMaxBytes)))
          if (!open) return void channel.end(rootInput(started, script.script))
          channel.write(rootInput(started, script.script, true))
          if (stop?.aborted) onStop()
          else stop?.addEventListener('abort', onStop, { once: true })
        })
    ).then(({ value }) => value)
  }

  return {
    probe,
    isConfirmed,
    /** 사용자가 창에서 이 파일의 저장을 확인했다. 처음 확인한 때부터 센다 */
    confirm(serverId: string, path: string): void {
      if (!grants.has(serverId) || isConfirmed(serverId, path)) return
      const files = confirmed.get(serverId) ?? new Map<string, number>()
      confirmed.set(serverId, files.set(path, Date.now()))
    },
    /** 이 연결에 통로가 열려 있다 */
    isOpen(server: Server, connection: VerifiedConnection): boolean {
      const grant = grants.get(server.id)
      return Boolean(grant && sameBound(grant.bound, boundTo(server)) && grant.channel?.connection === connection)
    },
    /** 비밀번호를 기억하고 있거나 통로가 열려 있다. 묻지 않고 해 볼 수 있다 */
    ready(server: Server, connection: VerifiedConnection): boolean {
      const grant = grants.get(server.id)
      return Boolean(grant && !expired(grant) && sameBound(grant.bound, boundTo(server)) && (grant.password || grant.channel?.connection === connection))
    },
    /**
     * 관리자 통로로 work를 돌린다. passive는 저절로 하는 확인이라 쓴 때를 미루지 않는다. 도는 동안에는 지워져도 통로와 비밀번호(사본)가 남아 끝까지 한다.
     * 열지 못하면 SudoError
     */
    async use<T>(server: Server, connection: VerifiedConnection, work: (admin: AdminWork) => Promise<T>, { passive = false } = {}): Promise<T> {
      const grant = grantOf(server)
      const password = grant.password && Buffer.from(grant.password)
      begin(grant)
      try {
        const session = await channelOf(server, grant, connection, password)
        return await work({
          session,
          run: (script, limits) =>
            run(server, connection, password, script, limits).catch((error: unknown) => {
              // 서버에서 비밀번호를 바꿨으면 여기서 처음 안다. 다시 보내지 않게 지운다
              if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === grant) forget(server.id)
              throw error
            })
        })
      } finally {
        password?.fill(0)
        end(server.id, grant, passive)
      }
    },
    /**
     * 받은 비밀번호가 맞는지 sudo로 해 보고, 맞으면 기억한다. password는 부른 쪽이 지운다.
     * 해 보는 사이에 그만뒀으면(wanted가 false) 맞아도 기억하지 않는다
     */
    async unlock(server: Server, connection: VerifiedConnection, password: Buffer, wanted: () => boolean = () => true): Promise<void> {
      forget(server.id)
      const grant = grantOf(server)
      begin(grant)
      try {
        const made = await start(server, connection, password)
        grant.channel = { connection, opening: Promise.resolve(made.session) }
        // 묻지 않았으면(NOPASSWD, 캐시) 맞는지 모르는 것이라 기억하지 않는다
        if (!wanted()) {
          if (grants.get(server.id) === grant) forget(server.id)
        } else if (made.asked && grants.get(server.id) === grant) {
          grant.password = Buffer.from(password)
          grant.unlocked = Date.now()
        }
      } finally {
        end(server.id, grant)
      }
    },
    forget,
    forgetAll(): void {
      for (const id of [...grants.keys()]) forget(id)
    },
    /** 서버를 지웠거나 주소·사용자·호스트 키가 바뀌었으면 지운다 */
    serversChanged(current: (serverId: string) => Server | undefined): void {
      for (const [id, grant] of [...grants]) {
        const now = current(id)
        if (!now || !sameBound(grant.bound, boundTo(now))) forget(id)
      }
    },
    /** 시험이 본다: 비밀번호를 기억하는 서버 */
    remembered: (serverId: string): boolean => Boolean(grants.get(serverId)?.password)
  }
}

export type Admin = ReturnType<typeof createAdmin>

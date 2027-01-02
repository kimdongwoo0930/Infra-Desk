// 연결마다 하나인 관리자 통로(sudo로 띄운 sftp-server)와 서버마다 하나인 sudo 비밀번호의 기억.
// 비밀번호는 main의 메모리에만 Buffer로 있고, 맞는 것이 확인된 것(sudo가 묻고 시작한 것)만 기억한다.
// 비밀번호는 마지막으로 쓴 뒤 idleMs, 받은 때부터 maxMs가 지나면(시계로 재서 잠자기 시간도 센다) 지운다. 통로는 channelIdleMs만 쉬어도 닫는다.
// 전송은 통로를 붙든다(hold). 붙든 동안에는 쉬는 시간을 세지 않고, 지워져도 열린 통로는 놓을 때까지 남는다. 비밀번호는 들고 있지 않는다
// pipe는 정해 둔 것만 읽는 root의 글 하나를 열어 둔 것이다. 쉬어서 잊는 것(15분)으로는 닫지 않고,
// 화면 잠금·잠자기·끄기, 서버의 삭제·바뀜, 비밀번호를 받은 때부터 maxMs에는 바로 닫는다
// 저절로 하는 확인(passive)은 쓴 것으로 세지 않는다.
// 지울 때 쓰는 중이면 통로는 그 일이 끝난 뒤에 닫는다
import type { ClientChannel } from 'ssh2'
import type { Server } from '../../../shared/models/server'
import { adminChannelIdleMs, adminIdleMs, adminMaxMs, sftpRequestTimeoutMs, sudoNoiseMaxBytes, sudoWaitMs } from '../../config/serverFiles'
import { adminScript, adminSftpScript, asRoot, probeScript, rootInput, SFTP_SERVERS, type Marks } from '../../commands/files/common/admin'
import { runScript, type CommandResult, type Requester, type Script, type Target } from '../../commands/run'
import type { Recorder } from '../../log/record'
import type { VerifiedConnection } from '../connection/client'
import { boundTo, sameBound, type Bound } from '../files/bound'
import { createSession, type Session } from '../files/session'
import { launch, SudoError } from './sudo'

export interface Probe {
  uid?: number
  mac: boolean
  sudo: 'none' | 'nopass' | 'password'
  /** 묻지도 않고 권한이 없다고 하는 sudo(sudo-rs). 비밀값 보기의 확인에만 쓴다 */
  refused?: true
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
  /** 글의 3으로 읽을 것. 보내고 닫는다. 비밀값일 수 있어 기록하지 않는다 */
  input?: Buffer
}

/** 관리자 권한으로 하는 일 하나 동안 쓰는 것 */
export interface AdminWork {
  session: Session
  /** 글 하나를 root로 돌린다. exit가 null이면 끝을 모른다. 시작하지 못했으면 SudoError */
  run(script: Script, limits: RootLimits): Promise<CommandResult>
}

/** 창에서 받아 아직 다 쓰지 않은 비밀번호 */
export interface Received {
  /** 받은 뒤로 화면 잠금·잠자기·끄기나 서버의 삭제·바뀜이 없었다 */
  valid: () => boolean
  /** 다 썼다. 비밀번호를 0으로 채운다 */
  done: () => void
}

/** 열어 둔 root의 글 하나 */
export interface Pipe<T> {
  /** attach가 만든 것 */
  value: T
  /** 닫혔다(잠금, 서버의 바뀜, 시간, 글이 끝남) */
  closed(): boolean
  /** 우리가 닫기 전에 서버 쪽에서 닫혔다 */
  dropped(): boolean
  /** reason은 이 PC의 기록에 남는다 */
  close(reason?: string): void
  /** quiet로 연 것이 됐다. 연 것을 적고, 닫는 것도 적는다 */
  loud(): void
}

/** 붙든 통로. 전송이 쓴다 */
export interface Hold extends AdminWork {
  /** 다 썼다. 여러 번 불러도 한 번만 */
  release(): void
}

interface Channel {
  opening?: Promise<Session>
  /** 이 통로로 하고 있는 일의 수 */
  active: number
  /** 통로를 마지막으로 쓴 때 */
  idleSince: number
  /** 통로가 쉬는 것을 재는 것 */
  rest?: NodeJS.Timeout
}

interface Grant {
  serverId: string
  bound: Bound
  password?: Buffer
  /** 마지막으로 쓴 때 (Date.now) */
  used: number
  /** 비밀번호를 받은 때 */
  unlocked?: number
  timer?: NodeJS.Timeout
  /** 이 비밀번호로 하고 있는 일의 수 */
  active: number
  channels: Map<VerifiedConnection, Channel>
}

const targetOf = (server: Server, connection: VerifiedConnection, log: Recorder): Target => ({ connection, server: { id: server.id, name: server.name }, log })

export function createAdmin({ sudo, log, idleMs = adminIdleMs, maxMs = adminMaxMs, channelIdleMs = adminChannelIdleMs, waitMs = sudoWaitMs, noiseMaxBytes = sudoNoiseMaxBytes, requestMs = sftpRequestTimeoutMs }: AdminOptions) {
  // 빈 이름으로 켜지 않는다. 시험이 빠뜨리면 이 컴퓨터의 sudo가 불릴 수 있다
  if (!sudo) throw new TypeError('sudo의 이름이 필요해요')
  const grants = new Map<string, Grant>()
  /** 연결마다 한 번만 본다 */
  const probes = new WeakMap<VerifiedConnection, Promise<Probe>>()
  /** 서버마다 마지막으로 본 것이 '묻지 않는 sudo'였는지 */
  const nopass = new Set<string>()
  const seen = new Map<string, { bound: Bound; probe: Probe }>()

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
      ...(said('refused') === 'yes' && { refused: true as const }),
      ...(index && /^\d+$/.test(index) && { sftpServer: SFTP_SERVERS[Number(index)] })
    }
  }

  /** sudo가 이제는 비밀번호를 묻는다. 아는 값을 바꿔 답 없는 sudo를 더 띄우지 않는다(계정이 잠길 수 있다) */
  function asksNow(serverId: string): void {
    const known = seen.get(serverId)
    if (known) known.probe.sudo = 'password'
    nopass.delete(serverId)
  }

  function probe(server: Server, connection: VerifiedConnection): Promise<Probe> {
    let found = probes.get(connection)
    if (!found) {
      found = look(server, connection).then((got) => {
        if (got.sudo === 'nopass') nopass.add(server.id)
        else nopass.delete(server.id)
        seen.set(server.id, { bound: boundTo(server), probe: got })
        return got
      })
      probes.set(connection, found)
      found.catch(() => probes.delete(connection))
    }
    return found
  }

  /** 창에서 받아 아직 다 쓰지 않은 것. 무효가 되면 바로 0으로 채운다 */
  const received = new Set<{ serverId: string; bound: Bound; password: Buffer }>()

  function revoke(gone: (one: { serverId: string; bound: Bound }) => boolean): void {
    for (const one of received) {
      if (!gone(one)) continue
      one.password.fill(0)
      received.delete(one)
    }
  }

  /** 열려 있거나 열고 있는 pipe. 비밀번호의 기억(grant)과 따로 둔다: 쉬어서 잊어도 남는다 */
  const pipes = new Set<{ serverId: string; bound: Bound; close: (reason?: string) => void }>()

  /** 서버마다 통로를 붙들고 있는 수. 비밀번호를 새로 받아도 이어 센다 */
  const holding = new Map<string, number>()

  function close(grant: Grant, connection: VerifiedConnection, channel: Channel): void {
    const { opening } = channel
    clearTimeout(channel.rest)
    channel.opening = undefined
    if (grant.channels.get(connection) === channel) grant.channels.delete(connection)
    void opening?.then(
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
    for (const [connection, channel] of grant.channels) if (channel.active === 0) close(grant, connection, channel)
  }

  const idle = (grant: Grant): boolean => grant.active === 0 && !holding.get(grant.serverId)

  /** 끝나는 때. 쓰거나 붙든 중에는 쉬는 시간을 세지 않지만 최대 시간은 센다 */
  const endsAt = (grant: Grant): number => Math.min(idle(grant) ? grant.used + idleMs : Number.POSITIVE_INFINITY, grant.unlocked === undefined ? Number.POSITIVE_INFINITY : grant.unlocked + maxMs)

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

  /** 지금 기억하는 것. 낡았거나 서버가 바뀌었으면 지우고 undefined */
  function current(server: Server): Grant | undefined {
    const grant = grants.get(server.id)
    if (grant && (expired(grant) || !sameBound(grant.bound, boundTo(server)))) {
      forget(server.id)
      return undefined
    }
    return grant
  }

  /** 지금 쓸 수 있는 것. 없으면 새로 만든다 */
  function grantOf(server: Server): Grant {
    let grant = current(server)
    if (!grant) {
      grants.set(server.id, (grant = { serverId: server.id, bound: boundTo(server), used: Date.now(), active: 0, channels: new Map() }))
      watch(server.id, grant)
    }
    return grant
  }

  async function start(server: Server, connection: VerifiedConnection, password: Buffer | undefined, allowed?: () => boolean): Promise<{ session: Session; asked: boolean }> {
    const { sftpServer } = await probe(server, connection)
    if (!sftpServer) throw new SudoError('failed')
    const { value, asked } = await launch(
      { target: targetOf(server, connection, log), sudo, password, allowed, waitMs, noiseMaxBytes, script: (program, marks) => adminSftpScript(program, marks, sftpServer) },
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

  function channelAt(grant: Grant, connection: VerifiedConnection): Channel {
    let channel = grant.channels.get(connection)
    if (!channel) grant.channels.set(connection, (channel = { active: 0, idleSince: Date.now() }))
    return channel
  }

  /** 열려 있으면 그대로, 아니면 하나만 연다. 여럿이 함께 불러도 sudo는 한 번. allowed는 읽기만 하는 일이 준다: false면 비밀번호를 보내지 않는다 */
  function open(server: Server, grant: Grant, connection: VerifiedConnection, channel: Channel, password: Buffer | undefined, allowed?: () => boolean): Promise<Session> {
    const held = channel.opening
    if (held) {
      return held.then(
        (session) => {
          if (!session.dead) return session
          if (channel.opening === held) channel.opening = undefined
          return open(server, grant, connection, channel, password, allowed)
        },
        (error: unknown) => {
          // 읽던 일이 열다가 그만둔 것이다. 잠가도 끝까지 하는 일은 자기 비밀번호로 다시 연다
          if (allowed || !password || !(error instanceof SudoError && error.kind === 'need-password')) throw error
          if (channel.opening === held) channel.opening = undefined
          return open(server, grant, connection, channel, password)
        }
      )
    }
    const opening = start(server, connection, password, allowed).then((made) => made.session)
    channel.opening = opening
    opening.catch((error: unknown) => {
      if (channel.opening === opening) channel.opening = undefined
      // 기억한 것이 더는 맞지 않는다
      if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === grant) forget(server.id)
    })
    return opening
  }

  function begin(grant: Grant, channel: Channel): void {
    grant.active++
    channel.active++
    clearTimeout(channel.rest)
  }

  function end(grant: Grant, connection: VerifiedConnection, channel: Channel, passive = false): void {
    const { serverId } = grant
    if (!passive) grant.used = channel.idleSince = Date.now()
    grant.active--
    channel.active--
    if (grants.get(serverId) !== grant) {
      if (channel.active === 0) close(grant, connection, channel)
      return
    }
    if (expired(grant)) return forget(serverId)
    watch(serverId, grant)
    if (channel.active > 0) return
    channel.rest = setTimeout(() => close(grant, connection, channel), Math.max(0, channel.idleSince + channelIdleMs - Date.now()))
    channel.rest.unref?.()
  }

  /** sent: 비밀번호를 보낼 일이 끝났다. launched: 시작했다. asked는 sudo가 물어서 보냈는지 */
  function run(
    server: Server,
    connection: VerifiedConnection,
    password: Buffer | undefined,
    script: Script,
    { signal, timeoutMs, stop, input }: RootLimits,
    { sent = () => {}, launched = () => {}, requester, allowed, quiet, maxBytes }: { sent?: () => void; launched?: (asked: boolean) => void; requester?: Requester; allowed?: () => boolean; quiet?: boolean; maxBytes?: number } = {}
  ): Promise<CommandResult> {
    // 시작 표시를 본 뒤에만 보낸다
    let started = ''
    /** 입력을 열어 둔다. 닫는 것으로 그만두라고 한다 */
    const open = Boolean(stop || script.stoppable)
    return launch(
      { target: targetOf(server, connection, quiet ? { record: () => {} } : log), sudo, password, allowed, waitMs, noiseMaxBytes, script: (program, marks) => adminScript(program, marks, ((started = marks.started), script), requester) },
      (channel: ClientChannel, rest: Buffer) =>
        new Promise<CommandResult>((resolve) => {
          sent()
          // 시작하는 사이에 그만뒀다. root에게 글을 보내지 않는다(이미 그만둔 신호는 아래에서 듣지 못한다)
          if (signal.aborted) {
            channel.close()
            return resolve({ ok: false, code: 'cancelled' })
          }
          let exit: number | null = null
          let out = Buffer.from(rest)
          let size = out.length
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
            resolve(maxBytes !== undefined && size > maxBytes ? { ok: false, code: 'too-big' } : { ok: true, stdout: out.toString('utf8'), exit: typeof code === 'number' ? code : exit })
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
            // 답을 다 받아야 하는 글(maxBytes)은 넘치면 그만둔다. 나머지는 끝의 표시만 보면 되니 뒤의 것을 남긴다
            .on('data', (data: Buffer) => {
              size += data.length
              if (maxBytes !== undefined && size > maxBytes) return onAbort()
              out = Buffer.concat([out, data]).subarray(-(maxBytes ?? noiseMaxBytes))
            })
          if (input) return void channel.end(Buffer.concat([Buffer.from(rootInput(started, script.script, true)), input]))
          if (!open) return void channel.end(rootInput(started, script.script))
          channel.write(rootInput(started, script.script, true))
          if (stop?.aborted) onStop()
          else stop?.addEventListener('abort', onStop, { once: true })
        })
    ).then(({ value, asked }) => {
      launched(asked)
      return value
    })
  }

  return {
    probe,
    /** 기억한 비밀번호가 있다 */
    hasPassword: (server: Server): boolean => Boolean(current(server)?.password),
    /** 사용자가 이 서버에서 관리자 권한이 드는 일을 했다. 기억한 비밀번호의 쉬는 시간을 다시 센다 */
    touch(server: Server): void {
      const grant = current(server)
      if (!grant?.password) return
      grant.used = Date.now()
      watch(server.id, grant)
    },
    /**
     * 글을 root로 띄워 열어 둔다. 글은 표준 입력의 끝(3)을 읽으며 기다리는 것이어야 한다. attach는 시작한 그 자리에서 불려서
     * 채널의 'data'를 붙인다. 비밀번호는 script()와 같다: 주면 맞을 때 기억하고, 없으면 기억한 것을 쓴다(passive면 쓴 때를 미루지 않는다).
     * 시작하지 못하면 SudoError. 여는 사이에 잠갔거나 서버가 바뀌었으면 'need-password'
     */
    async pipe<T>(
      server: Server,
      connection: VerifiedConnection,
      script: Script,
      attach: (channel: ClientChannel, rest: Buffer) => T,
      { password, wanted = () => true, passive = false, quiet = false, judge = false }: { password?: Buffer; wanted?: () => boolean; passive?: boolean; quiet?: boolean; judge?: boolean } = {}
    ): Promise<Pipe<T>> {
      if (password) forget(server.id)
      const grant = grantOf(server)
      const held = password ?? grant.password
      const copy = held && Buffer.from(held)
      const unlockedAt = password ? undefined : grant.unlocked
      let channel: ClientChannel | undefined
      let shut = false
      /** 우리가 닫기 전에 서버 쪽에서 닫혔다 */
      let dropped = false
      /** 열기를 마친 때. 닫는 것을 적는다 */
      let opened: number | undefined
      let until = Number.POSITIVE_INFINITY
      let timer: NodeJS.Timeout | undefined
      /** 쓰는 쪽이 첫 답을 보기 전에 서버가 닫았다. 무엇이라고 적을지는 그 답을 본 쪽이 안다 */
      let pending = false
      let judged = !judge
      const ended = (reason: string): void => {
        if (opened === undefined || quiet) return
        const entryOf = { server: { id: server.id, name: server.name }, requester: 'app' as const, risk: 'read' as const }
        log.record({ ...entryOf, label: '관리자 권한 통로 닫기', command: reason, result: 'ok', exit: 0, ms: Math.round(performance.now() - opened) })
      }
      const close = (reason = '다 썼음'): void => {
        if (shut) {
          if (pending) {
            pending = false
            ended(reason)
          }
          return
        }
        shut = true
        clearTimeout(timer)
        pipes.delete(entry)
        try {
          channel?.end()
          channel?.close()
        } catch {
          // 이미 끊긴 연결
        }
        if (!judged && dropped) pending = true
        else ended(reason)
      }
      // 열기 전에 넣는다. 여는 사이의 잠금이 닫게
      const entry = { serverId: server.id, bound: boundTo(server), close }
      pipes.add(entry)
      grant.active++
      let started = ''
      try {
        const { value, asked } = await launch(
          {
            target: targetOf(server, connection, quiet ? { record: () => {} } : log),
            sudo,
            password: copy,
            allowed: () => !shut && wanted() && (Boolean(password) || grants.get(server.id) === grant),
            waitMs,
            noiseMaxBytes,
            script: (program, marks) => adminScript(program, marks, ((started = marks.started), script), passive ? 'app' : 'user')
          },
          (made, rest) => {
            copy?.fill(0)
            channel = made
            made
              .on('close', () => {
                if (!shut) dropped = true
                close('서버에서 닫힘')
              })
              .on('error', () => {})
            const value = attach(made, rest)
            // 시작하는 사이에 닫았거나 그만뒀으면 root에게 글을 보내지 않는다
            if (shut || !wanted()) close('여는 중에 그만둠')
            if (shut) made.close()
            else made.write(rootInput(started, script.script, true))
            return value
          }
        )
        if (shut || !wanted()) throw new SudoError('need-password')
        // 묻지 않았으면(NOPASSWD) 맞는지 모르는 것이라 기억하지 않고, 시간의 끝도 글이 정한다
        if (asked) {
          const now = Date.now()
          if (password && grants.get(server.id) === grant) {
            grant.password = Buffer.from(password)
            grant.unlocked = now
          }
          until = (unlockedAt ?? now) + maxMs
          timer = setTimeout(() => close('비밀번호를 받은 지 오래됨'), Math.max(0, until - now))
          timer.unref?.()
        }
        opened = performance.now()
        return {
          value,
          // 타이머는 잠자기 동안 밀려서 쓸 때도 시계를 본다
          closed: () => {
            if (Date.now() >= until) close('비밀번호를 받은 지 오래됨')
            return shut
          },
          dropped: () => dropped,
          loud() {
            judged = true
            if (quiet) {
              quiet = false
              log.record({ server: { id: server.id, name: server.name }, requester: 'app', risk: 'read', label: `관리자 권한으로 ${script.label}`, command: '', result: 'ok', exit: 0, ms: 0 })
            }
            if (pending) {
              pending = false
              ended('서버에서 닫힘')
            }
          },
          close
        }
      } catch (error) {
        // 비밀번호 없이 되던 sudo가 이제는 묻는다. 우리가 그만둔 것이 아닐 때만
        if (!copy && !shut && wanted() && error instanceof SudoError && error.kind === 'need-password') asksNow(server.id)
        close()
        if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === grant) forget(server.id)
        throw error
      } finally {
        copy?.fill(0)
        grant.active--
        if (!passive) grant.used = Date.now()
        if (grants.get(server.id) === grant) {
          if (expired(grant)) forget(server.id)
          else watch(server.id, grant)
        }
      }
    },
    /** 비밀번호를 묻지 않고 할 수 있다고 알고 있다. 연결 없이 답한다 */
    silent: (server: Server): boolean => nopass.has(server.id) || Boolean(current(server)?.password),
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
      return Boolean(grant && sameBound(grant.bound, boundTo(server)) && grant.channels.get(connection)?.opening)
    },
    /** 비밀번호를 기억하고 있거나 통로가 열려 있다. 묻지 않고 해 볼 수 있다 */
    ready(server: Server, connection: VerifiedConnection): boolean {
      const grant = grants.get(server.id)
      return Boolean(grant && !expired(grant) && sameBound(grant.bound, boundTo(server)) && (grant.password || grant.channels.get(connection)?.opening))
    },
    /**
     * 관리자 통로로 work를 돌린다. passive는 저절로 하는 확인이라 쓴 때를 미루지 않는다. 도는 동안에는 지워져도 통로와 비밀번호(사본)가 남아 끝까지 한다.
     * reading(읽기만 하는 일)은 그만둔다: 그사이 지웠으면(잠금) 비밀번호를 보내지 않고 need-password. 열지 못하면 SudoError
     */
    async use<T>(server: Server, connection: VerifiedConnection, work: (admin: AdminWork) => Promise<T>, { passive = false, reading = false } = {}): Promise<T> {
      const grant = grantOf(server)
      const password = grant.password && Buffer.from(grant.password)
      const channel = channelAt(grant, connection)
      const allowed = reading ? () => grants.get(server.id) === grant : undefined
      begin(grant, channel)
      try {
        const session = await open(server, grant, connection, channel, password, allowed)
        // 저장이 여는 통로를 같이 기다렸을 수 있다
        if (allowed && password && !allowed()) throw new SudoError('need-password')
        return await work({
          session,
          run: (script, limits) =>
            run(server, connection, password, script, limits, { allowed }).catch((error: unknown) => {
              // 서버에서 비밀번호를 바꿨으면 여기서 처음 안다. 다시 보내지 않게 지운다
              if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === grant) forget(server.id)
              throw error
            })
        })
      } finally {
        password?.fill(0)
        end(grant, connection, channel, passive)
      }
    },
    /**
     * 전송이 통로를 붙든다. 놓을 때까지 쉬는 시간을 세지 않고, 지워져도 이 통로는 남는다. 비밀번호 사본은 들고 있지 않아서,
     * run은 부를 때마다 그때 기억하는 것을 쓰고 없으면 SudoError('need-password'). 열지 못하면 SudoError
     */
    async hold(server: Server, connection: VerifiedConnection): Promise<Hold> {
      const grant = grantOf(server)
      const password = grant.password && Buffer.from(grant.password)
      const channel = channelAt(grant, connection)
      holding.set(server.id, (holding.get(server.id) ?? 0) + 1)
      begin(grant, channel)
      let released = false
      const release = (): void => {
        if (released) return
        released = true
        const left = holding.get(server.id)! - 1
        if (left) holding.set(server.id, left)
        else holding.delete(server.id)
        // 다 놓은 때부터 쉬는 시간을 센다
        const now = grants.get(server.id)
        if (now && now !== grant) {
          now.used = Date.now()
          watch(server.id, now)
        }
        end(grant, connection, channel)
      }
      try {
        const session = await open(server, grant, connection, channel, password)
        return {
          session,
          async run(script, limits) {
            const now = current(server)
            const copy = now?.password && Buffer.from(now.password)
            if (now) now.used = Date.now()
            try {
              return await run(server, connection, copy, script, limits, { sent: () => copy?.fill(0), allowed: () => grants.get(server.id) === now })
            } catch (error) {
              if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === now) forget(server.id)
              throw error
            } finally {
              copy?.fill(0)
            }
          },
          release
        }
      } catch (error) {
        release()
        throw error
      } finally {
        password?.fill(0)
      }
    },
    /**
     * 받은 비밀번호가 맞는지만 sudo로 해 본다(비밀값 보기). 기억한 비밀번호를 쓰지도 바꾸지도 않고, 받은 것을 기억하지 않는다.
     * sudo의 서버 쪽 기억도 쓰지 않는다(-k). 'noask'는 sudo가 묻지 않아서 확인한 것이 없다. 틀리면 SudoError.
     * 권한이 없는 계정도 비밀번호가 맞으면 'ok'. 묻지도 않고 권한이 없다며 끝나면(sudo-rs) 'noask'. password는 부른 쪽이 지운다
     */
    async verify(server: Server, connection: VerifiedConnection, password: Buffer, wanted: () => boolean = () => true): Promise<'ok' | 'noask'> {
      const copy = Buffer.from(password)
      try {
        const { asked } = await launch(
          {
            target: targetOf(server, connection, { record: () => {} }),
            sudo,
            password: copy,
            allowed: wanted,
            waitMs,
            noiseMaxBytes,
            // sudo의 말을 알아볼 수 있게 C 로캘로
            script: (program, marks) => ({ label: '비밀번호 확인', script: `LC_ALL=C; export LC_ALL\n${asRoot(program, marks, 'exit 0')}`, requester: 'user', risk: 'read' })
          },
          (channel) => {
            channel.on('error', () => {})
            channel.resume()
            channel.end()
          }
        )
        return asked ? 'ok' : 'noask'
      } catch (error) {
        if (error instanceof SudoError && error.unauthorized) return 'ok'
        if (error instanceof SudoError && error.refused) return 'noask'
        throw error
      } finally {
        copy.fill(0)
      }
    },
    /**
     * 받은 비밀번호가 맞는지 sudo로 해 보고, 맞으면 기억한다. password는 부른 쪽이 지운다.
     * 해 보는 사이에 그만뒀으면(wanted가 false) 맞아도 기억하지 않는다
     */
    async unlock(server: Server, connection: VerifiedConnection, password: Buffer, wanted: () => boolean = () => true): Promise<void> {
      forget(server.id)
      const grant = grantOf(server)
      const channel = channelAt(grant, connection)
      begin(grant, channel)
      try {
        const made = await start(server, connection, password, wanted)
        channel.opening = Promise.resolve(made.session)
        // 묻지 않았으면(NOPASSWD) 맞는지 모르는 것이라 기억하지 않는다
        if (!wanted()) {
          if (grants.get(server.id) === grant) forget(server.id)
        } else if (made.asked && grants.get(server.id) === grant) {
          grant.password = Buffer.from(password)
          grant.unlocked = Date.now()
        }
      } finally {
        end(grant, connection, channel)
      }
    },
    /**
     * 글 하나를 root로 띄워 출력을 흘려 받는다(compose 재배포의 따라 읽기). 비밀번호는 기억한 것만.
     * 통로(pipe)와 달리 잊는 때(잠금, 시간)에 닫지 않는다. attach는 시작한 그 자리에서 불려 채널의 'data'를 붙인다
     */
    async follow<T>(server: Server, connection: VerifiedConnection, script: Script, attach: (channel: ClientChannel, rest: Buffer) => T, wanted: () => boolean = () => true, passive = false): Promise<T> {
      const grant = current(server)
      const copy = grant?.password && Buffer.from(grant.password)
      let started = ''
      try {
        const { value } = await launch(
          { target: targetOf(server, connection, { record: () => {} }), sudo, password: copy, allowed: () => wanted() && (!copy || grants.get(server.id) === grant), waitMs, noiseMaxBytes, script: (program, marks) => adminScript(program, marks, ((started = marks.started), script), 'user') },
          (channel, rest) => {
            const attached = attach(channel, rest)
            // 입력은 열어 둔다: 끝까지 받았다는 답을 보낸다(followCompose가 닫는다)
            channel.write(rootInput(started, script.script, true))
            return attached
          }
        )
        // passive: 저절로 다시 붙은 것은 기억한 비밀번호의 쓴 때를 미루지 않는다
        if (!passive && grant && grants.get(server.id) === grant) grant.used = Date.now()
        return value
      } catch (error) {
        if (error instanceof SudoError && error.kind === 'wrong' && grant && grants.get(server.id) === grant) forget(server.id)
        if (!copy && error instanceof SudoError && error.kind === 'need-password') asksNow(server.id)
        throw error
      } finally {
        copy?.fill(0)
      }
    },
    /**
     * pty 채널에서 글 하나를 sudo로 띄운다(컨테이너 셸). 비밀번호는 창에서 받아 기억한 것만, 물음 뒤에 한 번.
     * 채널은 사용자가 쓰는 터미널이라 잊는 때(잠금, 시간)에 닫지 않는다
     */
    async shell(
      server: Server,
      connection: VerifiedConnection,
      open: (script: Script) => Promise<ClientChannel | string>,
      script: (program: string, marks: Marks) => Script,
      wanted: () => boolean
    ): Promise<{ channel: ClientChannel; rest: Buffer }> {
      const grant = current(server)
      const copy = grant?.password && Buffer.from(grant.password)
      try {
        const { value } = await launch(
          { target: targetOf(server, connection, { record: () => {} }), sudo, password: copy, allowed: () => wanted() && (!copy || grants.get(server.id) === grant), waitMs, noiseMaxBytes, open, script },
          (channel, rest) => {
            channel.pause()
            return { channel, rest }
          }
        )
        if (grant && grants.get(server.id) === grant) grant.used = Date.now()
        return value
      } catch (error) {
        if (error instanceof SudoError && error.kind === 'wrong' && grant && grants.get(server.id) === grant) forget(server.id)
        if (!copy && error instanceof SudoError && error.kind === 'need-password') asksNow(server.id)
        throw error
      } finally {
        copy?.fill(0)
      }
    },
    /**
     * sftp-server 없이 글 하나만 root로. password는 창에서 받은 것이라 맞으면(sudo가 묻고 시작하면) 기억한다. 부른 쪽이 지운다.
     * password가 없으면 기억하는 것을 쓰고, remembered가 false면 그것도 쓰지 않는다(NOPASSWD로 저절로 하는 것).
     * passive는 저절로 하는 것이라 쓴 때를 미루지 않는다. 시작하지 못하면 SudoError
     */
    async script(
      server: Server,
      connection: VerifiedConnection,
      script: Script,
      limits: RootLimits,
      { password, wanted = () => true, remembered = true, passive = false, quiet = false, maxBytes }: { password?: Buffer; wanted?: () => boolean; remembered?: boolean; passive?: boolean; /** 부른 쪽이 한 줄로 적는다 */ quiet?: boolean; maxBytes?: number } = {}
    ): Promise<CommandResult> {
      if (password) forget(server.id)
      const grant = grantOf(server)
      const held = password ?? (remembered ? grant.password : undefined)
      const copy = held && Buffer.from(held)
      grant.active++
      /** sudo가 묻고 시작해서 맞다고 안 때 */
      let proved: number | undefined
      try {
        return await run(server, connection, copy, script, limits, {
          sent: () => copy?.fill(0),
          requester: passive ? 'app' : 'user',
          quiet,
          // 기억한 것은 그사이 지웠으면(잠금) 보내지 않는다
          allowed: password ? wanted : () => grants.get(server.id) === grant,
          maxBytes,
          launched: (asked) => void (asked && (proved = Date.now()))
        })
      } catch (error) {
        if (error instanceof SudoError && error.kind === 'wrong' && grants.get(server.id) === grant) forget(server.id)
        throw error
      } finally {
        copy?.fill(0)
        // 글이 끝난 뒤에 기억한다. 도는 동안 그만뒀거나 잠갔으면 남지 않는다
        if (password && proved !== undefined && wanted() && grants.get(server.id) === grant) {
          grant.password = Buffer.from(password)
          grant.unlocked = proved
        }
        grant.active--
        if (!passive) grant.used = Date.now()
        if (grants.get(server.id) === grant) {
          if (expired(grant)) forget(server.id)
          else watch(server.id, grant)
        }
      }
    },
    /** 이 앱이 앞서 본 것. 서버에 아무것도 보내지 않는다. 서버의 주소·사용자·호스트 키가 바뀌었으면 없다 */
    known(server: Server): Probe | undefined {
      const found = seen.get(server.id)
      return found && sameBound(found.bound, boundTo(server)) ? found.probe : undefined
    },
    forget,
    /** 창에서 비밀번호를 받은 그 자리에서 부른다(연결이나 차례를 기다리기 전에). 무효가 된 것은 sudo에 보내지 않는다 */
    receive(server: Server, password: Buffer): Received {
      const one = { serverId: server.id, bound: boundTo(server), password }
      received.add(one)
      return {
        valid: () => received.has(one),
        done: () => {
          password.fill(0)
          received.delete(one)
        }
      }
    },
    forgetAll(): void {
      revoke(() => true)
      for (const pipe of [...pipes]) pipe.close('잠금·잠자기·끄기')
      for (const id of [...grants.keys()]) forget(id)
    },
    /** 서버를 지웠거나 주소·사용자·호스트 키가 바뀌었으면 지운다 */
    serversChanged(current: (serverId: string) => Server | undefined): void {
      revoke(({ serverId, bound }) => {
        const now = current(serverId)
        return !now || !sameBound(bound, boundTo(now))
      })
      for (const pipe of [...pipes]) {
        const now = current(pipe.serverId)
        if (!now || !sameBound(pipe.bound, boundTo(now))) pipe.close('서버가 지워졌거나 바뀜')
      }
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

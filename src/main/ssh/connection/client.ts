// ssh2 연결을 만드는 곳은 여기 하나다. hostVerifier 없이는 만들 수 없다:
// ssh2는 hostVerifier를 빼면 아무 서버나 믿는다 (lib/protocol/kex.js)
// 연결 설정에는 로그인 정보를 넣지 않는다. 서버가 키의 주인임이 확인된 연결만 login()을 갖고,
// 로그인 정보는 login.ts가 authHandler의 next로만 보낸다
import type { Socket } from 'node:net'
import ssh2, { type ClientChannel } from 'ssh2'
// @ts-expect-error 타입이 없는 ssh2 안의 파일
import ssh2Constants from 'ssh2/lib/protocol/constants.js'
import { isTimeout } from './abort'
import { mountSftp } from './execSftp'
import { fingerprintOf, type HostKeyAlgorithm } from '../trust/hostKey'
import { runLogin, type LoginPlan, type LoginResult, type Reply, type Wire } from './login'
import { channelPacketMinBytes, greetingPeekMaxChars, kexAlgorithms, sshCompression, unsentMaxBytes } from '../../config/ssh'

export interface VerifiedOptions {
  /** 이미 연결된 소켓. 여기서부터는 이 함수가 닫는다 */
  socket: Socket
  username: string
  /** 서버에 달라고 할 호스트 키 방식 */
  algorithms: HostKeyAlgorithm[]
  /** true를 돌려줄 때만 이어 간다 */
  hostVerifier: (key: Buffer) => boolean
  signal: AbortSignal
  /** 살피는 신호. 로그인에 성공한 뒤부터 보낸다 */
  keepalive?: Keepalive
}

export interface Keepalive {
  intervalMs: number
  /** 답이 없는 신호를 이만큼 보냈으면 다음 차례에 끊는다 */
  countMax: number
}

export interface Pty {
  term: string
  cols: number
  rows: number
}

// ssh2의 표에는 IUTF8(RFC 8160의 42번)이 없어서 보내지 못한다. 없으면 리눅스의 줄 입력에서 백스페이스가 한글의 1바이트만 지운다
const terminalModes = (ssh2Constants as { TERMINAL_MODE: Record<string, number> }).TERMINAL_MODE
terminalModes['IUTF8'] = 42

/** ssh2의 SFTP에서 우리가 쓰는 것. 답의 모양은 서버가 정하므로 받는 쪽이 확인한다 */
export type SftpCallback<T = unknown> = (error?: (Error & { code?: unknown }) | null, value?: T) => void
export interface SftpChannel {
  realpath(path: string, done: SftpCallback): void
  stat(path: string, done: SftpCallback): void
  opendir(path: string, done: SftpCallback): void
  readdir(handle: Buffer, options: { full: true }, done: SftpCallback): void
  /** 'r+'는 쓸 수 있는지 보는 것(내용은 안 바뀐다), 'wx'는 임시 파일(이미 있으면 실패) */
  open(path: string, flags: 'r' | 'r+', done: SftpCallback): void
  open(path: string, flags: 'wx', attrs: { mode: number }, done: SftpCallback): void
  /** 새 파일. 권한은 서버의 umask대로 */
  open(path: string, flags: 'wx', done: SftpCallback): void
  write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, done: SftpCallback<void>): void
  unlink(path: string, done: SftpCallback<void>): void
  lstat(path: string, done: SftpCallback): void
  mkdir(path: string, done: SftpCallback<void>): void
  mkdir(path: string, attrs: { mode: number }, done: SftpCallback<void>): void
  futimes(handle: Buffer, atime: number, mtime: number, done: SftpCallback<void>): void
  /** statvfs@openssh.com. 서버가 모르면 던진다 */
  ext_openssh_statvfs(path: string, done: SftpCallback): void
  rmdir(path: string, done: SftpCallback<void>): void
  /** 이미 있으면 실패 */
  rename(from: string, to: string, done: SftpCallback<void>): void
  /** posix-rename@openssh.com. 있으면 조용히 덮어쓴다. 서버가 모르면 던진다 */
  ext_openssh_rename(from: string, to: string, done: SftpCallback<void>): void
  fsetstat(handle: Buffer, attrs: { mode: number }, done: SftpCallback<void>): void
  fstat(handle: Buffer, done: SftpCallback): void
  read(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number, done: SftpCallback<number>): void
  close(handle: Buffer, done: SftpCallback<void>): void
  end(): void
  on(event: 'error' | 'end' | 'close', listener: () => void): unknown
}

/** sftp()가 실패한 까닭: SFTP가 시작하기 전에 SFTP가 아닌 글이 왔다. 셸 설정이 글을 찍는 서버다 */
export const SFTP_NOISE = 'sftp-noise'

/** channel()이 실패한 까닭: 연결이 끊겨 답을 못 받았다. 명령이 서버에서 돌고 있을 수 있다 */
export const CHANNEL_LOST = 'channel-lost'

/** 지문을 통과했고 서버의 서명까지 확인된 연결 */
export interface VerifiedConnection {
  /** 한 번만 */
  login(plan: LoginPlan): Promise<LoginResult>
  /** 로그인한 뒤에만. 부르는 곳은 commands/run.ts 하나다 */
  channel(command: string): Promise<ClientChannel>
  /** 로그인한 뒤에만. 부르는 곳은 commands/terminal/shell.ts 하나다. env는 서버가 받아 주면 쓰이고, 거절해도 셸은 열린다(답을 기다리지 않는다) */
  shell(pty: Pty, env?: Record<string, string>): Promise<ClientChannel>
  /** pty가 있는 채널에서 명령 하나(컨테이너 셸). 부르는 곳은 commands/terminal/shell.ts 하나다 */
  terminal(command: string, pty: Pty): Promise<ClientChannel>
  /** 로그인한 뒤에만. 부르는 곳은 ssh/files/links.ts 하나다 */
  sftp(): Promise<SftpChannel>
  /** channel()로 띄운 것이 sftp-server일 때 그 채널 위에 SFTP를 올린다. 그 뒤로 channel은 쓰지 않는다 */
  sftpOver(channel: ClientChannel): Promise<SftpChannel>
  /** 연결한 뒤 서버가 다른 호스트 키를 내밀어 끊었다 */
  keyChanged(): boolean
  /** 이 연결이 확인한 서버의 지문(SHA256:…). 저장한 지문이 바뀌었는지 볼 때 쓴다 */
  fingerprint(): string
  /** 살피는 신호에 답이 없어서 끊었다 */
  wentSilent(): boolean
  /** 연결이 끊기면(우리가 닫아도) 한 번 부른다. 이미 끊겼으면 곧 부른다 */
  onClose(listener: () => void): void
  /** 로그인한 연결에 신호를 하나 보낸다. 시간 안에 답이 없으면 끊는다 */
  probe(timeoutMs: number): void
  /** 살피는 신호의 왕복 시간(ms). 늦거나 끊기면 undefined. 연결은 끊지 않는다 */
  roundTrip(timeoutMs: number): Promise<number | undefined>
  close(): void
}

export type HandshakeFailure =
  /** hostVerifier가 거절 */
  | 'rejected'
  | 'bad-signature'
  | 'no-common'
  /** SSH가 아닌 것이 답함 */
  | 'not-ssh'
  /** 인사말 전에 끊김 */
  | 'closed-early'
  | 'closed'
  /** 시간 안에 아무것도 오지 않음 */
  | 'silent'
  | 'stalled'
  | 'cancelled'
  | 'unknown'

export type Handshake = { ok: true; connection: VerifiedConnection } | { ok: false; code: HandshakeFailure }

/** 접속을 받지 않겠다고 SSH 서버가 인사말 대신 보내는 말 */
const REFUSAL = /MaxStartups|Not allowed at this time|Too many/i

export function openVerified({ socket, username, algorithms, hostVerifier, signal, keepalive }: VerifiedOptions): Promise<Handshake> {
  if (typeof hostVerifier !== 'function') throw new TypeError('hostVerifier가 필요해요')
  return new Promise((resolve) => {
    const client = new ssh2.Client()
    let accepted: Buffer | undefined
    let rejected = false
    let handshaken = false
    let done = false
    /** 로그인: authHandler가 건넨 next, 답을 기다리는 곳, 끊긴 이유 */
    let next: ((auth: unknown) => void) | undefined
    let waiting: ((reply: Reply) => void) | undefined
    let lost: { type: 'closed'; serverEnded: boolean; byPeer: boolean } | undefined
    let peerEnded = false
    let failure: Reply | undefined
    let onBanner: ((text: string) => void) | undefined
    // SSH 서버인지 가르려고 인사말이 왔는지만 본다. 받은 글은 화면에 옮기지 않는다
    let head = ''
    let greeted = false

    const tell = (reply: Reply): void => {
      const resolve = waiting
      waiting = undefined
      resolve?.(reply)
    }
    let listeners: (() => void)[] = []
    /** 열고 있는 SFTP에 글이 섞였을 때 */
    let noisy: (() => void) | undefined
    let silent = false
    let authenticated = false
    const drop = (serverEnded = false): void => {
      const first = !lost
      lost ??= { type: 'closed', serverEnded, byPeer: peerEnded }
      tell(lost)
      if (!first) return
      for (const listener of listeners.splice(0)) queueMicrotask(listener)
      // 로그인한 연결은 오래 쥐고 있는 것이라, 끊긴 것을 알면 남은 것도 닫는다
      if (authenticated) {
        client.destroy()
        socket.destroy()
      }
    }
    const allowed = (): boolean => !rejected && Boolean(accepted) && handshaken && !lost && !socket.destroyed
    const wire: Wire = {
      username,
      allowed,
      keyChanged: () => rejected,
      send(auth) {
        try {
          if (allowed()) next?.(auth)
          else drop()
        } catch {
          drop()
        }
      },
      reply: () => new Promise((resolve) => (lost ? resolve(lost) : (waiting = resolve)))
    }
    /**
     * 살피는 신호 하나를 보낸다. ssh2에는 답을 알려주는 ping이 없어서 살피는 신호와 같은 줄에 선다.
     * 답은 보낸 차례대로 온다. 연결이 닫혀도 replied가 불린다. 그때는 Error를 받는다
     */
    const ping = (replied: (error?: unknown) => void): void => {
      const internal = client as unknown as { _protocol: { ping(): void }; _callbacks: ((error?: unknown) => void)[] }
      internal._callbacks.push(replied)
      internal._protocol.ping()
    }
    let loggedIn = false
    const connection: VerifiedConnection = {
      login(plan) {
        if (loggedIn) return Promise.resolve({ ok: false, code: 'closed' })
        loggedIn = true
        onBanner = plan.onBanner
        return runLogin(wire, plan)
          .then((result) => {
            authenticated = result.ok
            // 로그인 성공과 끊김이 한 덩어리로 오면 drop()은 로그인 전이라 소켓을 남겼다
            if (lost) close()
            return result
          })
          // 이 함수가 붙든 것(물어서 받은 답까지)을 연결이 열려 있는 동안 남기지 않는다
          .finally(() => (onBanner = undefined))
      },
      channel: (command) =>
        new Promise((resolve, reject) => {
          if (!authenticated || !allowed()) return reject(new Error('로그인한 연결이 아니에요'))
          try {
            // ssh2는 끊기면 기다리던 것을 거절과 같은 말('Unable to exec')로 끝낸다. 'close'를 먼저 알리므로 그때 lost는 이미 있다
            client.exec(command, (error, channel) => (error ? reject(lost ? new Error(CHANNEL_LOST) : error) : resolve(channel)))
          } catch (error) {
            reject(error)
          }
        }),
      terminal: (command, pty) =>
        new Promise((resolve, reject) => {
          if (!authenticated || !allowed()) return reject(new Error('로그인한 연결이 아니에요'))
          try {
            client.exec(command, { pty: { ...pty, modes: { IUTF8: 1 } as never } }, (error, channel) => (error ? reject(error) : resolve(channel)))
          } catch (error) {
            reject(error)
          }
        }),
      shell: (pty, env) =>
        new Promise((resolve, reject) => {
          if (!authenticated || !allowed()) return reject(new Error('로그인한 연결이 아니에요'))
          try {
            client.shell({ ...pty, modes: { IUTF8: 1 } as never }, env ? { env } : {}, (error, channel) => (error ? reject(error) : resolve(channel)))
          } catch (error) {
            reject(error)
          }
        }),
      sftp: () =>
        new Promise((resolve, reject) => {
          if (!authenticated || !allowed()) return reject(new Error('로그인한 연결이 아니에요'))
          noisy = () => reject(new Error(SFTP_NOISE))
          try {
            client.sftp((error, channel) => (error ? reject(error) : resolve(channel as unknown as SftpChannel)))
          } catch (error) {
            reject(error)
          }
        }),
      sftpOver: (channel) => {
        if (!authenticated || !allowed()) return Promise.reject(new Error('로그인한 연결이 아니에요'))
        return new Promise((resolve, reject) => {
          noisy = () => reject(new Error(SFTP_NOISE))
          mountSftp(client, channel).then(resolve, reject)
        })
      },
      fingerprint: () => (accepted ? fingerprintOf(accepted) : ''),
      keyChanged: () => rejected,
      wentSilent: () => silent,
      onClose(listener) {
        if (lost) queueMicrotask(listener)
        else listeners.push(listener)
      },
      probe(timeoutMs) {
        if (!authenticated || lost) return
        const timer = setTimeout(() => {
          silent = true
          close()
        }, timeoutMs)
        try {
          ping(() => clearTimeout(timer))
        } catch {
          clearTimeout(timer)
          close()
        }
      },
      roundTrip(timeoutMs) {
        if (!authenticated || lost) return Promise.resolve(undefined)
        return new Promise((resolve) => {
          const sent = performance.now()
          // 늦은 답의 자리는 줄에 남는다. 빼면 뒤의 답이 앞의 것에 붙는다
          const timer = setTimeout(() => resolve(undefined), timeoutMs)
          const done = (value: number | undefined): void => {
            clearTimeout(timer)
            resolve(value)
          }
          try {
            ping((error) => done(lost || error instanceof Error ? undefined : performance.now() - sent))
          } catch {
            done(undefined)
          }
        })
      },
      close: () => close()
    }
    const close = (): void => {
      drop()
      client.destroy()
      socket.destroy()
    }
    const finish = (result: Handshake): void => {
      if (done) return
      done = true
      signal.removeEventListener('abort', onAbort)
      socket.off('data', peek)
      if (!result.ok) close()
      resolve(result)
    }
    const fail = (code: HandshakeFailure): void => finish({ ok: false, code })
    const ended = (): void => {
      if (done) return drop()
      if (rejected) fail('rejected')
      else if (greeted) fail('closed')
      else fail(head && !REFUSAL.test(head) ? 'not-ssh' : 'closed-early')
    }
    function onAbort(): void {
      if (!isTimeout(signal)) fail('cancelled')
      else fail(greeted ? 'stalled' : head ? 'not-ssh' : 'silent')
    }
    function peek(data: Buffer): void {
      if (greeted) return
      head = (head + data.toString('latin1')).slice(-greetingPeekMaxChars)
      greeted = /(^|\n)SSH-/.test(head)
    }

    // 끝난 뒤에 오는 오류도 받는다. 리스너가 없으면 앱이 죽는다
    socket.on('error', () => {})
    // FIN은 end로 오고, RST는 오류로만 온다
    socket.on('end', () => (peerEnded = true))
    // 서버가 우리 답은 읽지 않고 답할 것만 보내면 답이 메모리에 쌓인다
    socket.on('data', () => {
      if (socket.writableLength > unsentMaxBytes) close()
    })
    client
      .on('handshake', () => {
        handshaken = true
      })
      .on('error', (error: Error & { level?: string; code?: unknown }) => {
        // 서명하지 못한 것은 연결의 문제가 아니다. ssh2가 다음 것을 시도한다
        if (error.level === 'agent' || error.level === 'client-authentication') return
        // code가 2(protocol error)인 것은 서버가 로그인 도중에 끊으며 보낸 것. OpenSSH는 시도가 너무 많으면 이렇게 끊는다
        if (done) {
          // ssh2의 client-timeout은 로그인 뒤에는 살피는 신호에 답이 없는 것뿐이다
          if (error.level === 'client-timeout') silent = true
          return drop(error.code === 2)
        }
        // 글은 ssh2가 스스로 만든 것(handshake)만 본다. 서버가 끊으며 보낸 글도 message로 온다
        const ours = error.level === 'handshake' ? error.message : ''
        if (rejected) fail('rejected')
        else if (/no matching/i.test(ours)) fail('no-common')
        else if (/signature|does not match negotiated/i.test(ours)) fail('bad-signature')
        else ended()
      })
      .on('end', ended)
      .on('close', ended)
      .on('ready', () => tell({ type: 'success' }))
      .on('change password', () => tell({ type: 'password-change' }))
      .on('banner', (text: string) => onBanner?.(text))

    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      client.connect({
        sock: socket,
        username,
        readyTimeout: 0, // 시간은 진행기가 잰다
        // ssh2는 로그인에 성공한 뒤부터 센다. 답이 없으면 error를 내고 끊는다
        ...(keepalive && { keepaliveInterval: keepalive.intervalMs, keepaliveCountMax: keepalive.countMax }),
        algorithms: { serverHostKey: algorithms, kex: [...kexAlgorithms], compress: [...sshCompression] },
        // 처음에 통과한 키만. 키를 다시 바꿀 때(rekey)도 같은 키여야 한다
        hostVerifier: (key: Buffer): boolean => {
          let trusted = false
          try {
            trusted = !rejected && (accepted ? accepted.equals(key) : hostVerifier(key) === true)
          } catch {
            // 판정하다 실패하면 거절
          }
          if (trusted) accepted ??= Buffer.from(key)
          else {
            rejected = true
            queueMicrotask(() => (done ? close() : fail('rejected')))
          }
          return trusted
        },
        // 처음 불리는 때는 SERVICE_ACCEPT를 받은 뒤라 서버의 서명이 확인돼 있다.
        // next를 부르지 않으면 아무 로그인 요청도 나가지 않는다.
        // ssh2는 거절한 뒤에도 같이 온 데이터를 마저 처리할 수 있어 여기서 다시 확인한다
        authHandler: (_left: unknown, _partial: unknown, callback: (auth: unknown) => void) => {
          if (rejected || !accepted || !handshaken) {
            fail('rejected')
            drop()
            return undefined
          }
          next = callback
          if (!done) finish({ ok: true, connection })
          else tell(failure ?? { type: 'unusable' })
          failure = undefined
          return undefined
        }
      } as ssh2.ConnectConfig)
      // 서버가 받는 방식과 "더 필요하다"(partialSuccess)는 여기서만 늘 알 수 있다.
      // agent의 키를 차례로 쓰는 동안에는 authHandler에 오지 않는다
      const handlers = (client as unknown as { _protocol: { _handlers: Record<string, (...args: never[]) => void> } })._protocol._handlers
      const original = handlers['USERAUTH_FAILURE']!.bind(handlers) as (p: unknown, methods: string[], partial: boolean) => void
      // 서버가 끊겠다고 하면 ssh2는 우리 쪽만 닫고 상대가 닫기를 기다린다. 상대가 열어 두면 아무 알림도 없고
      // 살피는 신호도 조용히 멈춰서, 여기서 끊긴 것으로 친다
      const disconnect = handlers['DISCONNECT']!.bind(handlers) as (...args: unknown[]) => void
      handlers['DISCONNECT'] = ((...args: unknown[]) => {
        peerEnded = true
        disconnect(...args)
        // 로그인 중이어도 알린다. 로그인 성공과 한 덩어리로 오면 아직 authenticated가 아니다
        if (done) drop()
      }) as never
      // ssh2는 채널이 끝난(EOF, CLOSE) 뒤에 온 데이터도 스트림에 넣는다. 그 오류는 받을 곳이 없으면 앱을 죽인다
      const channels = (client as unknown as { _chanMgr: { get(id: number): unknown } })._chanMgr
      /** 첫 글을 받은 SFTP 채널. 글이 섞인 것은 true */
      const spoken = new WeakMap<object, boolean>()
      for (const name of ['CHANNEL_DATA', 'CHANNEL_EXTENDED_DATA']) {
        const push = handlers[name]!.bind(handlers) as (...args: unknown[]) => void
        handlers[name] = ((protocol: unknown, recipient: number, ...rest: unknown[]) => {
          const channel = channels.get(recipient) as { _init?: unknown; incoming?: { state: string } } | null | undefined
          if (channel?.incoming && channel.incoming.state !== 'open') return
          // SFTP 채널만 _init이 있다. type은 셸·명령과 같은 'session'이다
          if (name === 'CHANNEL_DATA' && typeof channel?._init === 'function') {
            const data = rest[0] as Buffer
            // SFTP의 첫 답은 길이(4byte)로 시작해서 첫 바이트가 0이다. 글은 0으로 시작하지 않는다
            if (!spoken.has(channel) && data.length > 0) {
              spoken.set(channel, data[0] !== 0)
              if (data[0] !== 0) noisy?.()
            }
            // 섞인 뒤의 것은 ssh2에 넘기지 않는다. 길이로 잘못 읽어 메모리를 잡는다
            if (spoken.get(channel)) return
          }
          push(protocol, recipient, ...rest)
        }) as never
      }
      // ssh2의 SFTP는 이상한 답을 받으면 'error'를 낸다. 채널을 우리에게 넘기기 전이나 처음 오류 뒤에는
      // 듣는 곳이 없어 앱이 죽는다. 채널이 생기자마자 하나 붙여 둔다
      const confirm = handlers['CHANNEL_OPEN_CONFIRMATION']!.bind(handlers) as (...args: unknown[]) => void
      handlers['CHANNEL_OPEN_CONFIRMATION'] = ((protocol: unknown, info: { recipient: number; packetSize?: unknown }) => {
        // confirm()이 채널을 넘기면 곧바로 보낼 수 있다. 그 전에 끊어야 ssh2가 그 크기로 자르지 않는다
        if (!(typeof info.packetSize === 'number' && info.packetSize >= channelPacketMinBytes)) return close()
        confirm(protocol, info)
        ;(channels.get(info.recipient) as { on?: (event: 'error', listener: () => void) => void } | null | undefined)?.on?.('error', () => {})
      }) as never
      handlers['USERAUTH_FAILURE'] = ((protocol: unknown, methods: string[], partial: boolean) => {
        failure = { type: 'failure', methods: [...methods], partial }
        // 추가 인증은 하지 않는다. ssh2가 다음 것을 보내기 전에 끝낸다
        if (partial) return tell(failure)
        original(protocol, methods, partial)
      }) as never
    } catch {
      fail('unknown')
    }
    // connect가 소켓을 멈춰 둔 상태라 ssh2와 함께 처음부터 받는다
    socket.on('data', peek)
  })
}

// ssh2 연결을 만드는 곳은 여기 하나다. hostVerifier 없이는 만들 수 없다:
// ssh2는 hostVerifier를 빼면 아무 서버나 믿는다 (lib/protocol/kex.js)
// 로그인 정보는 받는 자리가 없다. 서버가 키의 주인임이 확인된 데까지만 한다
import type { Socket } from 'node:net'
import ssh2 from 'ssh2'
import { isTimeout } from './abort'
import type { HostKeyAlgorithm } from './hostKey'

export interface VerifiedOptions {
  /** 이미 연결된 소켓. 여기서부터는 이 함수가 닫는다 */
  socket: Socket
  username: string
  /** 서버에 달라고 할 호스트 키 방식 */
  algorithms: HostKeyAlgorithm[]
  /** true를 돌려줄 때만 이어 간다 */
  hostVerifier: (key: Buffer) => boolean
  signal: AbortSignal
}

/** 지문을 통과했고 서버의 서명까지 확인된 연결. 로그인은 다음 조각에서 붙인다 */
export interface VerifiedConnection {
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

/**
 * 키 교환 방식은 이것만. diffie-hellman-*은 Electron의 암호 라이브러리에서
 * 확인하기 전의 서버가 앱 전체를 몇 초씩 멈추게 할 수 있다
 */
const KEX = [
  'curve25519-sha256',
  'curve25519-sha256@libssh.org',
  'ecdh-sha2-nistp256',
  'ecdh-sha2-nistp384',
  'ecdh-sha2-nistp521'
] as const

/** 접속을 받지 않겠다고 SSH 서버가 인사말 대신 보내는 말 */
const REFUSAL = /MaxStartups|Not allowed at this time|Too many/i

export function openVerified({ socket, username, algorithms, hostVerifier, signal }: VerifiedOptions): Promise<Handshake> {
  if (typeof hostVerifier !== 'function') throw new TypeError('hostVerifier가 필요해요')
  return new Promise((resolve) => {
    const client = new ssh2.Client()
    let accepted: Buffer | undefined
    let rejected = false
    let handshaken = false
    let done = false
    // SSH 서버인지 가르려고 인사말이 왔는지만 본다. 받은 글은 화면에 옮기지 않는다
    let head = ''
    let greeted = false

    const close = (): void => {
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
      head = (head + data.toString('latin1')).slice(-4096)
      greeted = /(^|\n)SSH-/.test(head)
    }

    // 끝난 뒤에 오는 오류도 받는다. 리스너가 없으면 앱이 죽는다
    socket.on('error', () => {})
    client
      .on('handshake', () => {
        handshaken = true
      })
      .on('error', (error: Error & { level?: string }) => {
        // 글은 ssh2가 스스로 만든 것(handshake)만 본다. 서버가 끊으며 보낸 글도 message로 온다
        const ours = error.level === 'handshake' ? error.message : ''
        if (rejected) fail('rejected')
        else if (/no matching/i.test(ours)) fail('no-common')
        else if (/signature|does not match negotiated/i.test(ours)) fail('bad-signature')
        else ended()
      })
      .on('end', ended)
      .on('close', ended)

    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      client.connect({
        sock: socket,
        username,
        readyTimeout: 0, // 시간은 진행기가 잰다
        algorithms: { serverHostKey: algorithms, kex: [...KEX] },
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
        authHandler: () => {
          if (rejected || !accepted || !handshaken) fail('rejected')
          else finish({ ok: true, connection: { close } })
          return undefined
        }
      })
    } catch {
      fail('unknown')
    }
    // connect가 소켓을 멈춰 둔 상태라 ssh2와 함께 처음부터 받는다
    socket.on('data', peek)
  })
}

// 로그인 순서. 먼저 아무것도 주지 않고(none) 서버가 받는 방식을 듣고, 받는 것일 때만 한 번 보낸다.
// 로그인 정보를 주는 함수는 서버가 그 방식을 받겠다고 한 뒤에야 부른다
import type ssh2 from 'ssh2'
import { abandon, isTimeout } from './abort'
import { sha2Only } from './sha2'

/** 지문을 통과한 연결(client.ts)이 여는 통로 */
export interface Wire {
  username: string
  /** 거절한 적이 없고, 지문을 통과했고, 서명까지 확인됐고, 연결이 살아 있음 */
  allowed(): boolean
  /** 서버가 처음과 다른 호스트 키를 내밀어 거절했음 */
  keyChanged(): boolean
  send(auth: Record<string, unknown>): void
  /** 다음 send의 답. send보다 먼저 부른다 */
  reply(): Promise<Reply>
}

export type Reply =
  | { type: 'success' }
  | { type: 'failure'; methods: string[]; partial: boolean }
  /** 서버까지 가지 않고 ssh2가 건너뜀 */
  | { type: 'unusable' }
  | { type: 'password-change' }
  /**
   * serverEnded: 서버가 이유 번호를 대고 끊음. 서버가 보낸 글은 보지 않는다.
   * byPeer: 서버가 스스로 끝냄(FIN이나 끊기 메시지). RST, 시간 초과, 우리가 닫은 것은 아니다
   */
  | { type: 'closed'; serverEnded: boolean; byPeer: boolean }

export type ProvideMethod = 'password' | 'publickey'

export type Credential =
  | { type: 'password'; password: string }
  | { type: 'publickey'; key: ssh2.ParsedKey }
  | { type: 'agent'; agent: ssh2.BaseAgent }

export interface LoginPlan {
  /** 'none'은 Tailscale SSH: 아무것도 주지 않는다 */
  want: ProvideMethod | 'none'
  /** undefined면 보내지 않고 그만둔다. 왜인지는 부른 쪽이 안다 */
  provide: (method: ProvideMethod) => Promise<Credential | undefined>
  /** 로그인 중에 서버가 보낸 글. 화면에 그대로 옮기지 않는다 */
  onBanner?: (text: string) => void
  signal: AbortSignal
}

export type LoginResult =
  /** method는 통한 방식. 'none'이면 아무것도 주지 않았다 */
  | { ok: true; method: 'none' | 'password' | 'publickey' | 'keyboard-interactive' }
  | { ok: false; code: 'not-accepted' | 'denied'; methods: string[] }
  | {
      ok: false
      code:
        | 'partial'
        | 'password-change'
        | 'keyboard-extra'
        | 'too-many'
        /** 비밀번호를 보냈더니 서버가 거절하지 않고 끊었다 */
        | 'password-cut'
        | 'rsa-sha1'
        | 'stopped'
        | 'untrusted'
        | 'timeout'
        | 'cancelled'
        | 'host-key-changed'
    }
  /** endedFirst: 아무것도 주기 전에(none) 서버가 스스로 끝냈다 */
  | { ok: false; code: 'closed'; endedFirst?: true }

interface Prompt {
  echo?: boolean
}

/** ssh2가 키 객체에 둔 개인 키를 놓는다. 연결을 열어 두는 동안 ssh2가 객체를 계속 쥐고 있다 */
function forget(key: ssh2.ParsedKey): void {
  for (const symbol of Object.getOwnPropertySymbols(key)) {
    if (symbol.description === 'Private key PEM' || symbol.description === 'Decrypted Key PEM') {
      ;(key as unknown as Record<symbol, unknown>)[symbol] = null
    }
  }
  // V8은 마지막 정규식이 본 글을 붙들고 있다. ssh2가 PEM의 줄을 정규식으로 나눠서 키 내용이 남는다
  /^/.exec('')
}

export async function runLogin(wire: Wire, plan: LoginPlan): Promise<LoginResult> {
  const result = await login(wire, plan)
  // 로그인하는 동안 서버가 다른 호스트 키를 내밀면 "끊겼다"가 아니다
  return !result.ok && wire.keyChanged() ? { ok: false, code: 'host-key-changed' } : result
}

async function login(wire: Wire, { want, provide, signal }: LoginPlan): Promise<LoginResult> {
  const { username } = wire
  let extraPrompt = false
  let refusedSha1 = false
  let usingAgent = false

  /** 하나 보내고 답을 기다린다. 비밀번호를 더 물으면 거기서 끝낸다 */
  const attempt = async (auth: Record<string, unknown>, asked?: Promise<Reply>): Promise<Reply | 'extra'> => {
    const reply = wire.reply()
    wire.send(auth)
    return abandon(asked ? Promise.race([reply, asked]) : reply, signal) as Promise<Reply | 'extra'>
  }

  const end = (reply: Reply | 'extra', method: Extract<LoginResult, { ok: true }>['method'], methods: string[]): LoginResult => {
    if (reply === 'extra' || extraPrompt) return { ok: false, code: 'keyboard-extra' }
    switch (reply.type) {
      case 'success':
        return { ok: true, method }
      case 'password-change':
        return { ok: false, code: 'password-change' }
      case 'closed':
        // agent의 키를 차례로 쓰는 도중에 서버가 끊은 것은 시도가 너무 많아서다
        if (reply.serverEnded && (method === 'password' || method === 'keyboard-interactive')) return { ok: false, code: 'password-cut' }
        if (usingAgent && reply.serverEnded) return { ok: false, code: 'too-many' }
        return { ok: false, code: 'closed', ...(method === 'none' && reply.byPeer && { endedFirst: true }) }
      case 'unusable':
        return refusedSha1 ? { ok: false, code: 'rsa-sha1' } : { ok: false, code: 'denied', methods }
      case 'failure':
        // 방식 목록 없이 "더 필요하다"는 것은 Tailscale의 거절이다
        if (reply.partial && reply.methods.length > 0) return { ok: false, code: 'partial' }
        return refusedSha1 ? { ok: false, code: 'rsa-sha1' } : { ok: false, code: 'denied', methods: reply.methods }
    }
  }

  try {
    if (!wire.allowed()) return { ok: false, code: 'untrusted' }
    const first = (await attempt({ type: 'none', username })) as Reply
    if (first.type !== 'failure' || first.partial) return end(first, 'none', [])

    const { methods } = first
    const method =
      want === 'publickey' && methods.includes('publickey')
        ? 'publickey'
        : want === 'password' && methods.includes('password')
          ? 'password'
          : want === 'password' && methods.includes('keyboard-interactive')
            ? 'keyboard-interactive'
            : undefined
    if (!method) return { ok: false, code: 'not-accepted', methods }

    if (!wire.allowed()) return { ok: false, code: 'untrusted' }
    const credential = await abandon(provide(method === 'publickey' ? 'publickey' : 'password'), signal)
    if (!credential) return { ok: false, code: 'stopped' }
    // 기다리는 사이에 키를 다시 바꾸다 거절됐을 수 있다
    if (!wire.allowed()) return { ok: false, code: 'untrusted' }

    if (method === 'keyboard-interactive') {
      if (credential.type !== 'password') return { ok: false, code: 'stopped' }
      let answered = false
      let extra: (value: 'extra') => void = () => {}
      const asked = new Promise<'extra'>((resolve) => (extra = resolve))
      const prompt = (_name: string, _info: string, _lang: string, prompts: Prompt[], finish: (answers: string[]) => void): void => {
        // 묻는 것이 하나이고 글자를 숨기는 칸일 때만, 한 번만 답한다
        if (!answered && prompts.length === 1 && prompts[0]!.echo === false && wire.allowed()) {
          answered = true
          const { password } = credential
          // 이 함수는 연결이 끝날 때까지 남는다
          credential.password = ''
          return finish([password])
        }
        extraPrompt = true
        extra('extra')
      }
      try {
        return end(await attempt({ type: 'keyboard-interactive', username, prompt }, asked as never), method, methods)
      } finally {
        // 아무것도 묻지 않고 받아주면 prompt가 비우지 않았다
        credential.password = ''
      }
    }

    if (credential.type === 'password') {
      // ssh2에는 지울 수 있는 버퍼로 넘기고, 답이 오면 0으로 덮는다
      const bytes = Buffer.from(credential.password)
      credential.password = ''
      try {
        return end(await attempt({ type: 'password', username, password: bytes }), method, methods)
      } finally {
        bytes.fill(0)
      }
    }
    usingAgent = credential.type === 'agent'
    if (credential.type === 'publickey') {
      const { key } = credential
      const sign = key.sign.bind(key)
      // 서명은 로그인마다 한 번. 서버가 거듭 시키면 그만큼 앱이 멈춘다
      let signed = false
      key.sign = ((data: Buffer, algorithm?: string) => {
        if (signed) return new Error('again')
        if (sha2Only(key.type, algorithm)) {
          signed = true
          return sign(data, algorithm)
        }
        refusedSha1 = true
        return new Error('sha1')
      }) as typeof key.sign
      try {
        return end(await attempt({ ...credential, username }), method, methods)
      } finally {
        forget(key)
      }
    }
    return end(await attempt({ ...credential, username }), method, methods)
  } catch (error) {
    if (signal.aborted) return { ok: false, code: isTimeout(signal) ? 'timeout' : 'cancelled' }
    // 로그인 정보를 준비하다 난 오류. 진행기가 글을 버리고 "문제가 생겼어요"라고 한다
    throw error
  }
}

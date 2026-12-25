// ssh-agent. 이 PC의 기본 것이나 서버에 따로 정한 것(경로 검사는 agentSocket.ts). 서버로 넘기는 기능(forward)은 켜지 않는다
import type { Socket } from 'node:net'
import ssh2 from 'ssh2'
import type { Os } from '../../../shared/config/os'
import { sha2Only } from './sha2'

export const WINDOWS_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'

/** 없으면 undefined */
export const defaultAgentSocket = (os: Os, env: NodeJS.ProcessEnv): string | undefined =>
  os === 'windows' ? WINDOWS_AGENT_PIPE : env['SSH_AUTH_SOCK'] || undefined

/** 서명을 부탁한 끝. failed는 agent가 거절함, abandoned는 답을 받기 전에 그만둠, unused는 부탁하지 않고 그만둠 */
export type SignOutcome = 'signed' | 'failed' | 'abandoned' | 'unused'
/** 서명을 부탁하기 전에 묻는다. 해도 되면 끝났을 때 부를 함수, 아니면 false */
export type SignAsking = (socket: string) => Promise<false | ((outcome: SignOutcome) => void)>

/**
 * 키 목록을 먼저 한 번 받아 두고 그것으로 로그인한다. 없음과 0개를 가려서 말하려는 것.
 * 연 연결은 모두 기억해서 close()에서 닫는다. 답이 없는 agent에 매달려 있지 않게
 */
export class LoginAgent extends ssh2.OpenSSHAgent {
  private readonly streams = new Set<Socket>()
  private keys: ssh2.ParsedKey[] = []
  private closed = false
  /** 이미 서명한 키 */
  private readonly signed = new Set<string>()
  /** 서명을 부탁하고 답을 기다리는 중 */
  signing = false
  /** agent가 서명을 거절함 (1Password에서 허용하지 않은 경우 등) */
  refused = false
  /** 서버가 SHA-1 서명만 받아서 서명하지 않음 */
  sha1Only = false
  /** 차례를 받고 아직 끝을 알리지 않은 서명 */
  private finishing: ((outcome: SignOutcome) => void) | undefined
  /** 이 로그인에서 agent가 서명해 줌 */
  approved = false
  /** agent가 가진 키의 수. only로 고르기 전 */
  total = 0

  /** asking이 막아서 서명을 부탁하지 않음 */
  held = false
  /** asking의 답(차례)을 기다리는 중 */
  queued = false

  /** only가 있으면 그 공개키만 서버에 내민다. asking이 없으면 바로 서명을 부탁한다 */
  private readonly only: Buffer | undefined
  private readonly asking: (() => ReturnType<SignAsking>) | undefined

  constructor(socketPath: string, only?: Buffer, asking?: () => ReturnType<SignAsking>) {
    super(socketPath)
    this.only = only
    this.asking = asking
  }

  override getStream(callback: Parameters<ssh2.OpenSSHAgent['getStream']>[0]): void {
    super.getStream((error, stream) => {
      const socket = stream as Socket | undefined
      if (socket) {
        if (this.closed) {
          socket.destroy()
          return callback(new Error('closed'))
        }
        this.streams.add(socket)
        socket.on('error', () => {}).once('close', () => this.streams.delete(socket))
      }
      callback(error, stream)
    })
  }

  /** 서버에 내밀 키의 수. 연결할 수 없으면 던진다 */
  list(): Promise<number> {
    return new Promise((resolve, reject) => {
      super.getIdentities((error, keys) => {
        if (error || !keys) return reject(error ?? new Error('no keys'))
        const all = keys as ssh2.ParsedKey[]
        this.total = all.length
        this.keys = this.only ? all.filter((k) => k.getPublicSSH().equals(this.only!)) : all
        resolve(this.keys.length)
      })
    })
  }

  override getIdentities(callback: Parameters<ssh2.OpenSSHAgent['getIdentities']>[0]): void {
    callback(undefined, this.keys)
  }

  // ssh2는 (키, 내용, { hash }, 콜백)으로 부른다
  override sign(...args: unknown[]): boolean {
    const [key, data, options, done] = args as [ssh2.ParsedKey, Buffer, { hash?: string }, (error?: Error | null, signature?: Buffer) => void]
    if (!sha2Only(key.type, options.hash)) {
      this.sha1Only = true
      done(new Error('sha1'))
      return false
    }
    // 거절한 뒤에는 다음 키도 부탁하지 않는다. 승인 창이 또 뜬다
    if (this.refused) {
      done(new Error('refused'))
      return false
    }
    // 앞의 부탁이 끝나기 전에 서버가 실패를 보내면 ssh2가 다음 키를 부탁한다. 승인 창이 겹치니 받지 않는다
    if (this.queued || this.signing) {
      done(new Error('busy'))
      return false
    }
    // 키마다 한 번. 서버가 거듭 시키면 agent에 그만큼 서명을 부탁하게 된다
    const id = key.getPublicSSH().toString('base64')
    if (this.signed.has(id)) {
      done(new Error('again'))
      return false
    }
    this.signed.add(id)
    const request = (finish?: (outcome: SignOutcome) => void): void => {
      this.signing = true
      this.finishing = finish
      super.sign(key, data, options as never, (error, signature) => {
        this.signing = false
        if (error) this.refused = true
        else this.approved = true
        this.finishing = undefined
        finish?.(!error ? 'signed' : this.closed ? 'abandoned' : 'failed')
        done(error, signature)
      })
    }
    if (!this.asking) request()
    else {
      this.queued = true
      void this.asking().then((finish) => {
        this.queued = false
        // 그만둔 로그인이다. ssh2에 답하지 않는다
        if (this.closed) return void (finish && finish('unused'))
        if (finish) return request(finish)
        this.held = true
        done(new Error('held'))
      })
    }
    return true
  }

  close(): void {
    this.closed = true
    // 답 없이 그만두는 서명. agent가 답하지 않아도 다음 차례가 막히지 않게
    this.finishing?.('abandoned')
    this.finishing = undefined
    for (const stream of this.streams) stream.destroy()
  }
}

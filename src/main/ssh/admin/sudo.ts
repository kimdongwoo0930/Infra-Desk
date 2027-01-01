// sudo로 띄운 것 하나를 시작시킨다. 비밀번호는 sudo의 물음(난수)이 stderr에 온 뒤에만, 한 번만 표준 입력으로 보낸다.
// root의 셸이 시작 표시를 찍은 뒤에야 넘겨준다. 서버가 쓴 글은 어디로도 내보내지 않는다
import { randomBytes } from 'node:crypto'
import type { ClientChannel } from 'ssh2'
import type { Marks } from '../../commands/files/common/admin'
import { openStdinScript, type Script, type Target } from '../../commands/run'

export type SudoFailure =
  /** 물었는데 줄 비밀번호가 없다 */
  | 'need-password'
  /** 비밀번호가 틀렸거나 sudo를 쓸 수 없는 계정. 횟수 제한이 1인 서버와 가를 수 없다 */
  | 'wrong'
  /** 시간 안에 물음도 표시도 없다(2단계 인증 같은 다른 물음) */
  | 'unusable'
  | 'failed'

export class SudoError extends Error {
  readonly kind: SudoFailure
  /** 비밀번호를 보낸 뒤에 안 됐다 */
  readonly sent: boolean
  /** 비밀번호는 통과했는데 이 계정에 그 명령의 권한이 없다고 sudo가 말했다 */
  readonly unauthorized: boolean
  /** 한 번도 묻지 않고 권한이 없다며 끝났다(sudo-rs). 확인할 비밀번호가 없는 계정이다 */
  readonly refused: boolean
  constructor(kind: SudoFailure, sent = false, unauthorized = false, refused = false) {
    super(kind)
    this.kind = kind
    this.sent = sent
    this.unauthorized = unauthorized
    this.refused = refused
  }
}

/**
 * sudo와 sudo-rs가 비밀번호를 확인한 뒤에 하는 말(LC_ALL=C). 물음 앞의 안내나 서버가 바꾼 '틀렸어요' 글에도 같은 말이
 * 있을 수 있어서, 비밀번호를 보낸 뒤의 글에서, 한 번만 묻고 sudo가 스스로 끝났을 때만 본다
 */
const UNAUTHORIZED = /not in the sudoers|is not allowed to (execute|run)|may not run sudo|afraid I can't do that/

/** 한 번만 묻는 서버는 '틀렸어요' 글 없이 이 말을 남기고 끝난다. 이것이 있으면 비밀번호가 틀린 것이다 */
const INCORRECT = /incorrect (password|authentication) attempt/

/** 비밀번호를 묻겠다는 말. 이것이 있으면 권한이 없다는 말이 같이 있어도 확인 창으로 내려가지 않는다 */
const ASKS = /a password is required|interactive authentication is required|a terminal is required/

export interface Launch {
  target: Target
  sudo: string
  script: (sudo: string, marks: Marks) => Script
  /** 부른 쪽의 것. 여기서는 읽기만 한다 */
  password?: Buffer
  /** 물음이 온 그때 아직 보내도 되는지. 그사이 그만뒀거나 화면을 잠갔으면 보내지 않는다 */
  allowed?: () => boolean
  waitMs: number
  noiseMaxBytes: number
  /** 채널을 여는 다른 방법(pty). 주면 sudo의 물음도 출력에 섞여 온다 */
  open?: (script: Script) => Promise<ClientChannel | string>
}

const newMarks = (): Marks => ({ prompt: `infradesk-ask-${randomBytes(16).toString('hex')}:`, started: `infradesk-go-${randomBytes(16).toString('hex')}` })

const count = (text: Buffer, mark: string): number => {
  let found = 0
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + mark.length)) found++
  return found
}

/**
 * started는 시작 표시를 본 그 자리에서(다음 글을 받기 전에) 불린다. 채널의 'data'를 거기서 붙인다.
 * rest는 표시와 한 덩어리로 온 뒤의 글이다. 글을 돌리면 그 출력이고, 말을 걸어야 답하는 것(sftp)에는 없어야 한다
 * asked는 sudo가 물어서 비밀번호를 보냈는지. 물었는데 시작했으면 그 비밀번호가 맞는 것이다
 */
export async function launch<T>(
  { target, sudo, script, password, allowed, waitMs, noiseMaxBytes, open }: Launch,
  started: (channel: ClientChannel, rest: Buffer) => T
): Promise<{ value: T; asked: boolean }> {
  const marks = newMarks()
  const channel = await (open ? open(script(sudo, marks)) : openStdinScript(target, script(sudo, marks), waitMs))
  if (typeof channel === 'string') throw new SudoError('failed')
  return new Promise((resolve, reject) => {
    let out = Buffer.alloc(0)
    let err = Buffer.alloc(0)
    let sent = false
    /** 비밀번호를 보낼 때까지 받은 글의 길이. 그 뒤의 글만 sudo의 판단이다 */
    let sentAt = 0
    let done = false
    const stop = (): void => {
      done = true
      clearTimeout(timer)
      channel.removeListener('data', onOut)
      channel.stderr.removeListener('data', onErr)
      channel.removeListener('close', onClose)
      // 읽어야 창이 막히지 않는다
      channel.stderr.resume()
    }
    // 두 번 물었으면 비밀번호가 틀린 것이다
    const unauthorized = (): boolean => {
      const said = open ? out : err
      if (!sent || count(said, marks.prompt) !== 1) return false
      const after = said.subarray(sentAt).toString('utf8')
      return UNAUTHORIZED.test(after) && !INCORRECT.test(after)
    }
    const refused = (): boolean => {
      const said = (open ? out : err).toString('utf8')
      return !sent && !said.includes(marks.prompt) && UNAUTHORIZED.test(said) && !ASKS.test(said)
    }
    /** ended: sudo가 종료 코드를 남기고 끝났다 */
    const fail = (kind: SudoFailure, ended = false): void => {
      if (done) return
      stop()
      channel.resume()
      try {
        channel.close()
      } catch {
        // 이미 끊긴 연결
      }
      reject(new SudoError(kind, sent, ended && unauthorized(), ended && refused()))
    }
    const onErr = (data: Buffer): void => {
      if (done) return
      err = Buffer.concat([err, data])
      if (err.length > noiseMaxBytes) return fail('failed')
      ask(err)
    }
    const ask = (text: Buffer): void => {
      const asked = count(text, marks.prompt)
      // 두 번 물었으면 틀린 것이다. 다시 보내지 않는다(계정이 잠길 수 있다)
      if (asked >= 2) return fail('wrong')
      if (asked === 1 && !sent) {
        if (!password || (allowed && !allowed())) return fail('need-password')
        sent = true
        sentAt = text.length
        const line = Buffer.concat([password, Buffer.from('\n')])
        channel.write(line, () => line.fill(0))
      }
    }
    const onOut = (data: Buffer): void => {
      if (done) return
      out = Buffer.concat([out, data])
      const at = out.indexOf(marks.started)
      if (at < 0) {
        // 시작 표시를 본 뒤에는 보내지 않는다(컨테이너 안의 글이 물음을 흉내 내도)
        if (open) ask(out)
        if (!done && out.length > noiseMaxBytes) fail('failed')
        return
      }
      stop()
      try {
        resolve({ value: started(channel, out.subarray(at + marks.started.length)), asked: sent })
      } catch {
        channel.close()
        reject(new SudoError('failed', sent))
      }
    }
    // 종료 코드 없이 닫힌 것은 연결이 끊긴 것
    const onClose = (code?: number | null): void => (typeof code === 'number' ? fail('wrong', true) : fail('failed'))
    // 비밀번호를 보낸 뒤에 늦는 것은 느린 서버다. 보내기 전이면 다른 것을 묻는 sudo와 가를 수 없다
    const timer = setTimeout(() => fail(sent ? 'failed' : 'unusable'), waitMs)
    channel.on('error', () => {})
    channel.stderr.on('error', () => {})
    channel.stderr.on('data', onErr)
    channel.on('close', onClose)
    channel.on('data', onOut)
  })
}

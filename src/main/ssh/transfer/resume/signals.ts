// 파일 하나를 옮기다 실패가 아닌 것으로 끝나는 길
import type { Ask } from './ledger'

/** 물어야 한다. 임시 파일은 둔다 */
export class AskError extends Error {
  readonly ask: Ask
  constructor(ask: Ask) {
    super('ask')
    this.ask = ask
  }
}

/** 마치지 못했고 나중에 이어 한다. busy: 연결은 되는데 서버가 아직 앞의 일을 한다 */
export class Interrupted extends Error {
  /** true는 서버가 아직 앞의 일을 해서 한참 뒤에, 'soon'은 곧 한 번 더(둘 다 횟수를 쓰지 않는다) */
  readonly busy: boolean | 'soon'
  constructor(busy: boolean | 'soon' = false, message = '') {
    super(message)
    this.busy = busy
  }
}

/** 관리자의 글을 돌릴 비밀번호가 없다. 올려 둔 것은 두고, 비밀번호를 받은 뒤 이어 한다 */
export class NeedPassword extends Interrupted {
  constructor() {
    super(false, NEED_PASSWORD)
  }
}
export const NEED_PASSWORD = '관리자 권한 확인이 필요해요'

/** 줄을 멈춘 까닭. 임시 파일을 지울지 가른다 */
export const PAUSE = 'pause'
/** 취소나 실패가 아니라 멈춰서 그만두는 것이다. 임시 파일을 둔다 */
export const paused = (signal: AbortSignal): boolean => signal.aborted && signal.reason === PAUSE

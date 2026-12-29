// 목록(queue.ts)과 방향마다의 일(download/, upload/) 사이의 모양
import type { DownloadLook, NameAnswer, Skipped, Transfer } from '../../../shared/models/transfer'
import type { Result } from '../../../shared/models/result'
import type { Server } from '../../../shared/models/server'
import type { Session } from '../files/session'
import type { Hands } from './hands'
import type { Share } from './slots'
import type { Accepted, Partial } from './resume/ledger'

export interface FileContext {
  server: Server
  /** 줄의 손. session은 그 SFTP */
  hands: Hands
  session: Session
  /** 취소했거나 멈췄다. 이어 할 것이면 reason이 PAUSE */
  signal: AbortSignal
  /** 지난번에 옮기다 만 것 */
  partial: Partial | undefined
  /** 옮기는 동안 적어 둔다. 지우려면 undefined */
  keep(partial: Partial | undefined): void
  /** 물은 것에 답한 값 */
  accepted: Accepted | undefined
  /** 끊겼다 이어 하는 줄이다 */
  interrupted: boolean
  /** 전에 잡았던 파일이다 */
  again: boolean
  /** 지난번에 받는 쪽에 주려던 이름(번호가 붙은 것) */
  tried: string | undefined
  trying(name: string): void
  /** 앞부분을 견주는 중 */
  checking(on: boolean): void
  /** 이 파일에서 지금까지 옮긴 양 */
  progress(bytes: number): void
  /** 이 파일이 훑은 것보다 이만큼 크다. 이 파일이 실패하면 되돌린다 */
  grow(extra: number): void
  /** 받는 쪽이 같은, 도는 줄들의 남은 양(이 줄도) */
  pending(): number
  /** 줄의 이름이 정해졌다(번호가 붙었을 수 있다) */
  named(name: string): void
  /** 조각의 자리 */
  slots: Share
  /** 멈출 수 없는 단계(덮어쓰기)에 들어갔다·나왔다 */
  finishing(on: boolean): void
}

/** 옮긴 뒤에 남은 일(덮어쓰기). 줄의 자리는 비우고 결과만 기다린다 */
export interface Later {
  later: Promise<void>
}

/** 취소했거나 멈춘 줄에도 꼭 알려야 하는 실패(서버에 남긴 파일이 있다) */
export class Warned extends Error {}

/** 목록의 한 줄이 할 일. 방향마다 만든다 */
export interface Work {
  direction: Transfer['direction']
  name: string
  isFolder: boolean
  skipped?: Skipped
  /** 업로드만. 화면이 고른 서버의 폴더 */
  folder?: string
  /** 관리자 권한으로 옮긴다 */
  admin?: true
  /** 권한이 없어서 못 옮긴 것이다. 관리자 권한이면 될 수 있다 */
  denied?(error: unknown): boolean
  /** 이 줄을 관리자 권한으로 바꾼다. 못 하는 방향은 없다 */
  elevate?(): void
  /** 파일마다의 크기 */
  sizes: number[]
  /** 조각 자리를 나누는 단위(채널, 서버의 연결)와 수, 조각의 크기 */
  slots: { per: 'channel' | 'server'; count: number; chunk: number }
  /** 받는 쪽의 폴더를 만든다. 줄에서 한 번, 파일보다 먼저 */
  folders(hands: Hands, signal: AbortSignal, named: (name: string) => void): Promise<void>
  file(index: number, context: FileContext): Promise<void | Later>
  /** 그 파일의 줄 아래 상대 경로 */
  where(index: number): string
  reason(error: unknown): string
  /** 까닭이 말하는 폴더의 전체 경로 */
  place?(error: unknown): string | undefined
  /** 폴더에서 몇 개만 실패했을 때 */
  failedMany(count: number, reason: string): string
  /** 줄의 일이 모두 끝났다(다 됐든 멈췄든 취소했든). connected: 끊겨서 멈춘 것이 아니다 */
  ended?(connected: boolean): void | Promise<void>
  /** 받은 파일에 "인터넷에서 받음" 표시를 붙인 적이 있다 */
  marked?: true
  /** 받은 것이 생긴 자리. 보이기에 쓴다 */
  path?: string
  /** 이어 하기 전에. 할 수 없으면 까닭(남은 양이 들어갈 자리, 받는 폴더) */
  ready?(hands: Hands, remaining: number): Promise<string | undefined>
  /** 취소했거나 버리는 줄에 남은 임시 파일. 지우지 않고 남기는 것이 있으면 알릴 말을 돌려준다 */
  discard?(server: Server, partial: Partial): string | void
  /** 지금까지 만든 서버·이 PC의 폴더. plan과 함께 work를 다시 만든다 */
  folderPaths?(): (string | null)[]
  /** 디스크에 적어 두고 다시 만드는 데 쓰는 것 */
  readonly plan?: unknown
}

/** 훑어 본 것. 답을 받으면 줄이 된다 */
export interface Looked {
  value: Omit<DownloadLook, 'ticket'>
  checkName(key: number, name: string): Promise<string | null>
  resolve(answers: NameAnswer[]): { ok: true; works: Work[] } | { ok: false; code: 'need-answer' | 'invalid-name' | 'invalid-request' }
  /** 받는 쪽에 자리가 있는지. pending은 같은 곳으로 도는 것의 남은 양 */
  room(works: Work[], pending: number): Promise<Result<void>>
}

/** 고른 것을 훑는다. 실패는 던지지 않고 돌려준다 */
/** asAdmin: 사용자가 관리자 권한으로 보겠다고 했다 */
export type Prepare = (server: Server, signal: AbortSignal, asAdmin?: boolean) => Promise<Result<Looked>>

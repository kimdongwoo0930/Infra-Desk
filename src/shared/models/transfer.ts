// 전송(다운로드, 업로드)의 모양. 화면에는 이 PC의 경로가 가지 않는다
import type { Result } from './result'

export type TransferState =
  | 'waiting'
  | 'scanning'
  | 'running'
  | 'done'
  /** message에 까닭. left가 있으면 그 파일만 다시 할 수 있다 */
  | 'stopped'
  /** 끊겼거나 앱을 껐다 켰다. auto면 연결되면 저절로 이어지고, 아니면 눌러야 한다 */
  | 'paused'
  /** ask에 물을 것. 답하면 이어진다 */
  | 'asking'
  | 'cancelled'

/** 목록의 한 줄. 폴더도 한 줄이다 */
export interface Transfer {
  id: number
  serverId: string
  direction: 'download' | 'upload'
  /** 받는 쪽(다운로드는 이 PC, 업로드는 서버)에 생기는 이름 */
  name: string
  isFolder: boolean
  files: number
  filesDone: number
  bytes: number
  bytesDone: number
  state: TransferState
  message?: string
  /** 'paused'에서 */
  auto?: true
  /** 'asking'에서. source: 보낼 파일이 바뀌었다, target: 덮어쓸 파일이 바뀌었다 */
  ask?: { kind: 'source' | 'target'; count: number; /** 덮어쓰다 멈춘 파일이 있다 */ began?: true; /** 폴더에서만. 물은 파일의 자리 몇 개 */ places?: string[] }
  /** 'stopped'에서 다시 해 볼 수 있는 파일 수 */
  left?: number
  /** 이어 붙이기 전에 앞부분을 견주는 중 */
  checking?: true
  /** 폴더에서 실패한 파일의 자리(줄 아래의 상대 경로). 앞의 몇 개만 */
  failures?: string[]
  /** message가 말하는 폴더의 전체 경로 */
  place?: string
  /** 다운로드: 이번에 켠 동안 받은 파일에 "인터넷에서 받음" 표시를 붙였다 */
  marked?: true
  /** 관리자 권한으로 옮기는 줄 */
  admin?: true
  /** 'stopped': 권한이 없어 못 옮긴 것을 관리자 권한으로 다시 할 수 있다 */
  canAdmin?: true
  /** 'paused': 관리자 비밀번호를 받아야 이어 한다 */
  needsPassword?: true
  /** 껐다 켠 '멈춤' 줄에서, 앞서 못 옮긴 파일의 수와 첫 까닭 */
  before?: { failed: number; reason: string }
  /** 덮어쓰는 중. 취소해도 이 파일은 끝까지 한다 */
  finishing?: true
  /** 업로드만. 올린 서버의 폴더(고른 것이 그 바로 아래에 생긴다) */
  folder?: string
  /** 폴더 안에서 건너뛴 것이 있을 때만 */
  skipped?: Skipped
}

/** 폴더 안에서 옮기지 않고 건너뛴 수 */
export interface Skipped {
  links: number
  /** FIFO, 장치, 소켓 */
  special: number
  /** UTF-8이 아닌 이름 */
  badName: number
  /** 권한이 없어 못 읽는 폴더 */
  denied: number
}

/** 받는 쪽에 이미 있는 이름 하나 */
export interface SameName {
  key: number
  /** 받는 폴더(다운로드는 이 PC, 업로드는 서버) 아래의 자리. 'a/b/c' */
  path: string
  name: string
  incoming: 'file' | 'dir'
  /** other: 링크나 특수 파일 */
  existing: 'file' | 'dir' | 'other'
  canMerge: boolean
  canOverwrite: boolean
  /** 이 번호의 폴더를 합칠 때만 묻는다 */
  within?: number
  /** 이름 바꾸기의 처음 값 */
  suggested: string
  /** 받는 쪽에 있는 것과 보낼 것의 크기와 수정한 때(ms). 폴더의 크기는 0 */
  there: { size: number; modifiedAt: number }
  coming: { size: number; modifiedAt: number }
}

export type NameAnswer = { key: number } & ({ do: 'overwrite' | 'skip' | 'merge' } | { do: 'rename'; name: string })

export interface DownloadLook {
  ticket: number
  files: number
  bytes: number
  same: SameName[]
  skipped: Skipped
  /** 관리자 권한으로 훑은 것 */
  admin?: true
  /** 권한에 막혀 뺀 것이 있고, 비밀번호를 받으면 그것도 받을 수 있다 */
  needsAdmin?: true
}

export interface TransferBridge {
  /** 서버에서 고른 것과 폴더 안을 훑는다(다운로드). 다음 단계는 ticket으로만 */
  look(serverId: string, paths: string[]): Promise<Result<DownloadLook>>
  /** 이 PC의 파일(끌어 놓은 것)을 folder로 올릴 때. 경로는 preload가 꺼낸다. 다음 단계는 다운로드와 같다 */
  lookUpload(serverId: string, folder: string, files: File[]): Promise<Result<DownloadLook>>
  /** main이 띄운 창에서 올릴 것을 고른다. 그만두면 null. what은 Windows와 리눅스에서만 쓰인다(맥은 한 창에서 둘 다) */
  pickUpload(serverId: string, folder: string, what: 'file' | 'folder'): Promise<Result<DownloadLook> | null>
  /** pickUpload의 창에서 골랐다. 이제 살펴본다 */
  onPicked(cb: (serverId: string) => void): () => void
  lookCancel(serverId: string): Promise<void>
  /** 같은 이름마다의 답. 돌려주는 것은 목록에 생긴 줄의 번호 */
  start(serverId: string, ticket: number, answers: NameAnswer[]): Promise<Result<number[]>>
  /** 이름 바꾸기로 적은 이름을 쓸 수 있는지. 못 쓰면 까닭 */
  checkName(serverId: string, ticket: number, key: number, name: string): Promise<string | null>
  list(): Promise<Transfer[]>
  /** 켤 때 멈춘 채 되살린 줄. 한 번 켜는 동안 한 번만 온다 */
  takeRestored(): Promise<Transfer[]>
  /** 끝났거나 멈췄거나 취소한 줄 하나를 목록에서 지운다 */
  remove(id: number): Promise<void>
  cancel(id: number): Promise<void>
  /** 멈춘 줄을 이어 하거나('paused', left가 있는 'stopped'), 물은 것에 답한다('asking', count는 보고 답한 물음의 수). 답하지 않으려면 cancel */
  /**
   * 관리자 줄은 비밀번호가 필요하거나 올릴 폴더를 다시 확인해야 하면 'need-admin'. 창을 띄운 뒤 asAdmin으로 다시 부른다.
   * canAdmin인 줄을 관리자로 바꾸는 것도 asAdmin
   */
  resume(id: number, answer?: 'source' | 'target', count?: number, asAdmin?: boolean): Promise<Result<true>>
  /**
   * 권한에 막혀 'need-admin'이나 needsAdmin으로 답한 마지막 것을 관리자 권한으로 다시 훑는다.
   * asked는 그 답의 번호(need-admin은 asked, needsAdmin은 ticket). 그 사이에 다른 것이 막혔으면 거절한다
   */
  lookAsAdmin(serverId: string, asked: number): Promise<Result<DownloadLook>>
  resumeAll(serverId: string): Promise<void>
  cancelAll(serverId: string): Promise<void>
  clearDone(serverId: string): Promise<void>
  /** 받은 것을 Finder·탐색기에서 보인다 */
  reveal(id: number): Promise<Result<void>>
  /** 다운로드 폴더를 고르는 창을 띄운다. 그만두면 null */
  pickFolder(): Promise<string | null>
  onChanged(cb: (all: Transfer[]) => void): () => void
}

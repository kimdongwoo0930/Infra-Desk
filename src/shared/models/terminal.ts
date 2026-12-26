// 터미널에서 main, preload, 화면이 같이 쓰는 모양
import type { ServerStatus } from './status'

export interface TerminalSize {
  cols: number
  rows: number
}

/** user와 host는 열 때의 것. 서버를 편집해도 열린 터미널에는 그대로다 */
export interface TerminalInfo {
  id: string
  user: string
  host: string
}

export type TerminalStart =
  | { ok: true }
  /** status는 연결하지 못한 까닭. 개요와 같은 글을 보인다. 없으면 까닭을 모른다 */
  | { ok: false; reason: 'connect'; status?: ServerStatus }
  /** 서버가 셸을 주지 않음 / 여는 동안 닫음 / 모르는 번호 */
  | { ok: false; reason: 'refused' | 'cancelled' | 'unknown' }

/** exit는 셸이 끝남(code는 서버가 알려줄 때만), lost는 연결이 끊김, removed는 서버를 목록에서 지움 */
export interface TerminalEnd {
  reason: 'exit' | 'lost' | 'removed'
  at: number
  code?: number
}

export type TerminalEvent = { id: string; type: 'data'; data: Uint8Array } | ({ id: string; type: 'end' } & TerminalEnd)

/** 셸이 내는 것을 받는 쪽 */
export interface TerminalSink {
  /** 다 그리면 drawn을 부른다. 안 부르면 밀려서 셸이 멈춘다 */
  data(chunk: string | Uint8Array, drawn: () => void): void
  end(end: TerminalEnd): void
}

/** 터미널 화면과 셸 사이의 통로 하나. 끝난 뒤 다시 열 때는 새로 만든다. 화면은 상대가 SSH인지 연습용 셸인지 모른다 */
export interface TerminalChannel {
  /** 셸을 연다. 한 번만 (다시 불러도 같은 답) */
  open(size: TerminalSize, sink: TerminalSink): Promise<TerminalStart>
  /** 사용자가 친 것을 셸로. 너무 길어 받지 않았으면 false */
  send(data: string): Promise<boolean>
  resize(size: TerminalSize): void
  close(): void
}

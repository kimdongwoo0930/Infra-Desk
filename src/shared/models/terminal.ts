// 터미널 화면과 셸 사이의 통로. 화면은 상대가 SSH인지 연습용 셸인지 모른다
export interface TerminalChannel {
  /** 사용자가 친 것을 셸로 */
  send(data: string): void
  /** 셸이 내는 것. 돌려준 함수를 부르면 그만 받는다 */
  onData(cb: (data: string) => void): () => void
  resize(cols: number, rows: number): void
}

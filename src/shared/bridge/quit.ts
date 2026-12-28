// 끄거나 창을 닫으려 할 때와, 전송이 끝나면 끄려고 기다릴 때 화면과 main이 주고받는 것

/** logout: Windows의 로그아웃·종료. 전송 때문에는 막지 않는다 */
export type QuitReason = 'quit' | 'close' | 'logout'

/** seen: 물음을 받았다(화면이 살아 있다). proceed: 꺼도 된다. later: 전송이 끝나면 끈다 */
export type QuitAnswer = 'seen' | 'cancel' | 'proceed' | 'later'

export interface QuitWait {
  /** 끝나면 끄려고 기다리는 중. left는 남은 전송·복사·삭제의 수 */
  waiting: { left: number; offline: boolean } | null
  /** 못 끝낸 것이 있어 기다림을 풀었다. 한 번만 온다. serverId는 [보기]가 갈 곳, message는 복사·삭제의 까닭 */
  failed?: { kind: 'transfer' | 'copy' | 'remove'; count: number; serverId: string; message?: string }
}

export interface QuitBridge {
  state(): Promise<QuitWait>
  /** [그만두기] */
  stop(): Promise<void>
  onChanged(cb: () => void): () => void
}

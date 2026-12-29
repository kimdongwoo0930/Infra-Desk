/** 실패는 throw가 아니라 값으로 돌려준다. IPC를 지나면 오류 종류가 사라지기 때문 */
export type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string; /** 터미널에 복사해 칠 명령 */ command?: string; /** 'need-admin': 창의 답에 함께 내는 번호 */ asked?: number }
export type Unsubscribe = () => void
export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

/** 서버를 목록에서 지운 결과. 그 서버의 터미널 중 끝난 것을 확인하지 못한 것이 있으면 true */
export interface ServerRemoved {
  terminalsMayRemain: boolean
}

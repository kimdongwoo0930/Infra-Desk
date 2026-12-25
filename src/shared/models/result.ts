/** 실패는 throw가 아니라 값으로 돌려준다. IPC를 지나면 오류 종류가 사라지기 때문 */
export type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string; /** 터미널에 복사해 칠 명령 */ command?: string }
export type Unsubscribe = () => void
export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

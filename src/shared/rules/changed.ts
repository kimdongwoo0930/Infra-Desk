// 덮어쓰기: 같은 이름 창에서 보여 준 것이 덮기 직전에도 그대로인지. 다운로드와 업로드가 같이 쓴다

/** 크기(byte)와 수정한 때(ms. 0이면 모른다) */
export interface Stamp {
  size: number
  modifiedAt: number
}

/** 때를 모르면 크기만 본다 */
export const changedSince = (shown: Stamp, now: Stamp): boolean => shown.size !== now.size || (shown.modifiedAt !== 0 && now.modifiedAt !== 0 && shown.modifiedAt !== now.modifiedAt)

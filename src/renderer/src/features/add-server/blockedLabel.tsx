// 가져오기 목록에서 이름 아래에 붙는 짧은 이름표. "등록 불가능"이라는 말은 여기에서만 붙인다
import type { ReactNode } from 'react'

export function RowNote({ children }: { children: ReactNode }) {
  return <span className="w-fit max-w-44 rounded-md bg-surface-hover px-2 py-0.5 text-label break-keep text-ink-secondary">{children}</span>
}

/** Git 전용 서버와 이 기기는 고장이 아니라서 까닭만 적는다 */
export const blockedLabel = ({ reason, message }: { reason: string; message: string }): string =>
  reason === 'not-a-server' || reason === 'this-device' ? message : `등록 불가능 · ${message}`

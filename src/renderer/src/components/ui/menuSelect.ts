// 고른 일은 메뉴가 닫히고 포커스가 연 곳으로 돌아간 뒤에 한다.
// 바로 하면 거기서 연 창이 사라질 메뉴 항목을 '연 곳'으로 기억해 포커스를 잃는다
import { useRef } from 'react'

export function useMenuSelect() {
  const pending = useRef<(() => void) | null>(null)
  return {
    select: (action: () => void) => {
      pending.current = action
    },
    onCloseAutoFocus: () => {
      const action = pending.current
      pending.current = null
      // Radix가 이 콜백 바로 뒤에 포커스를 옮기므로 한 박자 늦춘다
      if (action) setTimeout(action)
    }
  }
}

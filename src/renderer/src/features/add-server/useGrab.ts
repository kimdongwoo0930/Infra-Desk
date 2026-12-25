// 탭을 연 직후 한 번, 보여줄 것이 준비되면 첫 칸에 포커스를 둔다
import { useEffect } from 'react'
import { focusLate } from '../../lib/focus'
import { useAdd } from './store'

export function useGrab(selector: string, ready = true): void {
  const grab = useAdd((s) => s.grab)
  useEffect(() => {
    if (!grab || !ready) return
    // 메뉴나 단추가 포커스를 돌려놓은 뒤에
    window.setTimeout(() => {
      focusLate(document.querySelector<HTMLElement>(selector))
      useAdd.setState({ grab: false })
    }, 50)
  }, [grab, ready, selector])
}

// 이 자리가 지금 보이는지: 가운데 탭을 바꾸거나 창을 가리면 아니다
import { useEffect, useState } from 'react'

export function useShown(element: HTMLElement | null): boolean {
  const [inView, setInView] = useState(true)
  const [page, setPage] = useState(document.visibilityState !== 'hidden')
  useEffect(() => {
    const change = (): void => setPage(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])
  useEffect(() => {
    if (!element) return
    // display:none이 된 것도 알려 준다
    const observer = new IntersectionObserver((entries) => setInView(entries.at(-1)!.isIntersecting))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return inView && page
}

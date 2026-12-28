import { useEffect, useRef, useState } from 'react'

/** 잠깐인 것은 보이지 않고, 한 번 보인 것은 곧바로 사라지지 않게 한 busy */
export function useHeld(busy: boolean, delayMs: number, minMs: number): boolean {
  const [shown, setShown] = useState(false)
  const since = useRef(0)
  useEffect(() => {
    if (busy === shown) return
    const wait = busy ? delayMs : since.current + minMs - performance.now()
    const timer = setTimeout(
      () => {
        since.current = performance.now()
        setShown(busy)
      },
      Math.max(0, wait)
    )
    return () => clearTimeout(timer)
  }, [busy, shown, delayMs, minMs])
  return shown
}

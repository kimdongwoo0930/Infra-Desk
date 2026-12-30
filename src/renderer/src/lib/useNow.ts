import { useEffect, useState } from 'react'

/** 떠 있는 동안 ms마다 바뀌는 지금 시각 */
export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(timer)
  }, [ms])
  return now
}

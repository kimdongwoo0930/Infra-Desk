// 시간 초과와 취소를 AbortSignal 하나로 다룬다. 이유의 이름으로 둘을 가른다

export const timeoutReason = (): DOMException => new DOMException('시간 초과', 'TimeoutError')

export const isTimeout = (signal: AbortSignal): boolean => (signal.reason as Error | undefined)?.name === 'TimeoutError'

/** 멈출 수 없는 일을 그만 기다린다. 늦게 온 결과와 오류는 버린다 */
export function abandon<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

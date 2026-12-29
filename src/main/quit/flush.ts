// will-quit에서 아직 적는 것이 있으면 잠깐 막고, 다 적은 뒤에 다시 끈다. Electron을 부르지 않아서 시험할 수 있다

export interface Pending {
  /** 적는 중이거나 적을 것이 남았다 */
  busy: () => boolean
  idle: () => Promise<unknown>
}

/**
 * app.quit()을 지금의 일이 끝난 뒤에 부른다. will-quit이나 before-quit이 도는 중에(그 안의 약속이 이어지는 것도) 부른
 * quit은 말없이 무시되어 앱이 남는다
 */
export const quitSoon = (quit: () => void): void => void setImmediate(quit)

/** 적을 것이 없으면 막지 않는다. 맥에서 로그아웃할 때 막으면 로그아웃이 취소된다 */
export function flushBeforeQuit(event: { preventDefault(): void }, pending: Pending[], quit: () => void): void {
  if (!pending.some(({ busy }) => busy())) return
  event.preventDefault()
  void Promise.all(pending.map(({ idle }) => idle())).finally(() => quitSoon(quit))
}

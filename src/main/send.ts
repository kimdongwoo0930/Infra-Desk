import { BrowserWindow, type WebContents } from 'electron'

/** 닫히는 중인 창에는 보내지 않는다. 없어진 것에 보내면 main이 오류를 던진다 */
export function sendTo(contents: WebContents | undefined, channel: string, ...args: unknown[]): void {
  if (contents && !contents.isDestroyed()) contents.send(channel, ...args)
}

export function sendToWindows(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) sendTo(window.webContents, channel, ...args)
  }
}

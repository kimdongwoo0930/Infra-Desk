// 화면 밖(확인이 끝났을 때 등)에서 알림창을 띄운다. 알림창 자체는 AppShell이 가진다
import type { ToastData } from '../components/ui/Toast'
import { noticeNameMaxChars } from '../config/notices'

type Notice = Omit<ToastData, 'id'>

let show: (notice: Notice) => void = () => {}

let hide: (tag: string) => void = () => {}

export const notify = (notice: Notice): void => show(notice)
export const closeNotices = (tag: string): void => hide(tag)

export function setNotifier(next: (notice: Notice) => void, close: (tag: string) => void): void {
  show = next
  hide = close
}

/** 알림 한 줄에 들어갈 만큼만 */
export const shortName = (name: string): string => (name.length > noticeNameMaxChars ? `${name.slice(0, noticeNameMaxChars - 1)}…` : name)

// 화면 밖(확인이 끝났을 때 등)에서 알림창을 띄운다. 알림창 자체는 AppShell이 가진다
import type { ToastData } from '../components/ui/Toast'
import { noticeNameMaxChars } from '../config/notices'

type Notice = Omit<ToastData, 'id'>

let show: (notice: Notice) => void = () => {}

let hide: (tag: string) => void = () => {}

let change: (tag: string, notice: Partial<Notice>) => void = () => {}

export const notify = (notice: Notice): void => show(notice)
export const closeNotices = (tag: string): void => hide(tag)
/** 떠 있는 알림의 글만 바꾼다. 다시 튀어나오지 않고, 닫은 알림은 되살리지 않는다 */
export const updateNotice = (tag: string, notice: Partial<Notice>): void => change(tag, notice)

export function setNotifier(next: (notice: Notice) => void, close: (tag: string) => void, update: (tag: string, notice: Partial<Notice>) => void = () => {}): void {
  show = next
  hide = close
  change = update
}

/** 알림 한 줄에 들어갈 만큼만 */
export const shortName = (name: string): string => (name.length > noticeNameMaxChars ? `${name.slice(0, noticeNameMaxChars - 1)}…` : name)

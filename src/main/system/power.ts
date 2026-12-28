// 잠자기와 화면 잠금 소식. powerMonitor를 쓰는 곳은 여기 하나다. 앱이 준비된 뒤에 부른다
import { powerMonitor } from 'electron'

export function watchPower(onSleep: () => void, onWake: () => void): void {
  powerMonitor.on('suspend', onSleep)
  powerMonitor.on('resume', onWake)
}

/** 화면이 잠기거나 잠자기에 들어간다. 'lock-screen'은 맥과 Windows에만 있다 */
export function watchLock(onLock: () => void): void {
  powerMonitor.on('suspend', onLock)
  powerMonitor.on('lock-screen', onLock)
}

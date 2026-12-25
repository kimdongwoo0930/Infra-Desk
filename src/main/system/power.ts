// 잠자기 소식. powerMonitor를 쓰는 곳은 여기 하나다. 앱이 준비된 뒤에 부른다
import { powerMonitor } from 'electron'

export function watchPower(onSleep: () => void, onWake: () => void): void {
  powerMonitor.on('suspend', onSleep)
  powerMonitor.on('resume', onWake)
}

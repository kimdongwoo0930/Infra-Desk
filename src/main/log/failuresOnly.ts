// 주기마다 보내는 읽기의 기록. 성공은 적지 않고, 이어지는 실패는 처음 것만 적는다(5초마다 쌓이면 하루 한도가 찬다).
// 성공한 뒤의 실패는 다시 적는다. 우리가 그만둔 것은 실패가 아니다. 실패와 성공을 번갈아 하는 서버는 한 시간의 수로 막는다
import { hourMs } from '../../shared/config/time'
import { failureLinesPerHour } from '../config/files'
import type { Recorder } from './record'

export function failuresOnly(log: Recorder, now: () => number = () => performance.now()): Recorder {
  /** 실패가 이어지는 중인 서버와 명령 */
  const failing = new Set<string>()
  /** 지난 한 시간에 적은 때 */
  const written = new Map<string, number[]>()
  return {
    record(entry) {
      if (entry.result === 'cancelled') return
      const key = `${entry.server.id ?? entry.server.name}\n${entry.label}`
      if (entry.result === 'ok' && !entry.exit) return void failing.delete(key)
      if (failing.has(key)) return
      failing.add(key)
      const recent = (written.get(key) ?? []).filter((at) => now() - at < hourMs)
      if (recent.length >= failureLinesPerHour) return
      written.set(key, [...recent, now()])
      log.record(entry)
    }
  }
}

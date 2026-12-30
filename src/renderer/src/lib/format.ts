// 화면에 적는 시각, 크기, 기간
import { dayMs, hourMs, minuteMs } from '../../../shared/config/time'
const GB = 1024 ** 3
const MB = 1024 ** 2

const pad = (n: number): string => String(n).padStart(2, '0')

export const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString()

export const monthDay = (at: number): string => `${new Date(at).getMonth() + 1}/${new Date(at).getDate()}`

/** '14:20', 다른 날이면 '12/21 14:20' */
export function clock(at: number, now = Date.now()): string {
  const date = new Date(at)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return sameDay(at, now) ? time : `${monthDay(at)} ${time}`
}

/** '9일', 하루가 안 되면 '5시간', '12분' */
export function duration(ms: number): string {
  if (ms >= dayMs) return `${Math.floor(ms / dayMs)}일`
  if (ms >= hourMs) return `${Math.floor(ms / hourMs)}시간`
  return `${Math.max(1, Math.floor(ms / minuteMs))}분`
}

/** 켜진 시각에서 계산한다 */
export const uptime = (bootedAt: number, now: number): string => `업타임 ${duration(now - bootedAt)}`

/** 100 이상은 정수, 그 아래는 소수 한 자리 (0이면 뺀다) */
const short = (n: number): string => (n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10))

export const gigabytes = (bytes: number): string => short(bytes / GB)

/** 1 GB부터 GB. 0이 아닌데 "0 MB"로 적지 않는다 */
export const size = (bytes: number): string => (bytes >= GB ? `${gigabytes(bytes)} GB` : `${bytes > 0 ? Math.max(1, Math.round(bytes / MB)) : 0} MB`)

/** "13.1 / 44.1 GB". 단위가 다르면 각각 적는다("300 MB / 44.1 GB") */
export const usedOfTotal = (used: number, total: number): string => {
  const first = size(used)
  const second = size(total)
  const [amount, unit] = first.split(' ')
  return `${second.endsWith(` ${unit}`) ? amount : first} / ${second}`
}

/** reference로 단위를 정한다. 1 MB/s부터 MB/s */
export const rate = (bytes: number, reference = bytes): string =>
  reference >= MB ? `${(bytes / MB).toFixed(1)} MB/s` : `${Math.round(bytes / 1024)} KB/s`

export const percentOf = (used: number, total: number): number => (total > 0 ? Math.round((used / total) * 100) : 0)

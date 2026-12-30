// 한 번 읽은 날것. 쌓인 값(카운터)은 앞의 것과 견줘야 뜻이 있다(rates.ts)
import { deviceNameMaxChars, lineMaxChars } from '../config/monitoring'
import { BEGIN, END } from '../commands/monitoring/common/frame'
import { shown } from '../../shared/rules/text'

export interface Sample {
  /** 서버의 시계(초). 리눅스는 업타임, 맥은 단조 시계. 없으면 읽는 쪽이 이 컴퓨터의 것으로 채운다 */
  time?: number
  /** 켤 때마다 달라지는 값. 달라지면 재부팅한 것이다 */
  bootId?: string
  cores?: number
  uptime?: number
  load?: [number, number, number]
  /** 리눅스: 쌓인 CPU 시간 */
  cpuTicks?: { total: number; idle: number; iowait: number; steal: number }
  /** 맥: 1초 동안 잰 것 */
  cpuPercent?: number
  memory?: { used: number; total: number }
  swap?: { used: number; total: number }
  /** 장치마다 쌓인 byte. [받음, 보냄] */
  net?: Map<string, [number, number]>
  /** 장치마다 쌓인 byte. [읽음, 씀] (리눅스) */
  disk?: Map<string, [number, number]>
  /** 디스크마다 쌓인 byte. 읽고 쓴 것을 나누지 못한다(맥) */
  diskTotal?: Map<string, number>
  tcp?: { out: number; retrans: number }
}

/** 0 이상의 정수만. 정확히 담지 못할 만큼 큰 것은 버린다 */
export function count(text: string | undefined): number | undefined {
  if (!text || !/^\d{1,16}$/.test(text)) return undefined
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : undefined
}

/** "12.34" 같은 0 이상의 수 */
export function decimal(text: string | undefined): number | undefined {
  if (!text || !/^\d{1,15}(\.\d{1,9})?$/.test(text)) return undefined
  return Number(text)
}

export const deviceName = (text: string): string => shown(text.trim(), deviceNameMaxChars)

/**
 * 표시 사이의 글. 끝 표시가 없으면(잘린 출력) undefined. 표시는 한 줄 전체일 때만이다(이름에 그 글이 든 마운트가 있을 수 있다).
 * 너무 긴 줄은 버린다
 */
export function body(stdout: string): string | undefined {
  const lines = stdout.replace(/\r/g, '').split('\n')
  const from = lines.lastIndexOf(BEGIN)
  const to = lines.indexOf(END, from + 1)
  if (from < 0 || to < 0) return undefined
  // 빈 줄은 뜻이 없고, 줄바꿈만 긴 글은 나누는 일이 되풀이돼 느리다
  return lines.slice(from + 1, to).filter((line) => line && line.length <= lineMaxChars).join('\n')
}

/** names의 "@@이름" 줄로 나뉜 글. 다른 "@@" 줄은 글의 일부다 */
export function sections(text: string, names: readonly string[]): Map<string, string> {
  const found = new Map<string, string[]>()
  let current: string[] | undefined
  for (const line of text.split('\n')) {
    const name = line.startsWith('@@') ? line.slice(2) : undefined
    if (name !== undefined && names.includes(name)) found.set(name, (current = []))
    else current?.push(line)
  }
  return new Map([...found].map(([name, lines]) => [name, lines.join('\n')]))
}

// 화면이 갖는 로그 줄: 이어 붙이기, 상한, 겹침, 찾기, 색, 저장할 글. 화면 없이 시험한다
import { logFoundMax, logKeepLines, logMarksPerLine } from '../../../../shared/config/containers'
import type { LogLine } from '../../../../shared/models/containers'

export interface Row extends LogLine {
  /** 줄마다 하나. 앞에서 버려도 바뀌지 않는다 */
  seq: number
}

/** 앞의 줄 뒤에 붙인다. 넘치면 오래된 것부터 버린다. seen은 이어 받을 때 이미 가진 줄인지 */
export function append(rows: readonly Row[], lines: readonly LogLine[], seen?: (line: LogLine) => boolean, keep = logKeepLines): { rows: Row[]; added: number } {
  let seq = (rows.at(-1)?.seq ?? 0) + 1
  const fresh: Row[] = []
  for (const line of lines) if (!seen?.(line)) fresh.push({ ...line, seq: seq++ })
  if (fresh.length === 0) return { rows: rows as Row[], added: 0 }
  const all = rows.concat(fresh)
  return { rows: all.length > keep ? all.slice(all.length - keep) : all, added: fresh.filter((line) => line.skipped === undefined).length }
}

/**
 * 화면에 있는 줄과, 위를 읽는 동안 상한이 차서 따로 모으는 새 줄.
 * 읽던 줄은 버리지 않고, 맨 아래로 가면 새 것으로 바꾼다
 */
export interface Held {
  rows: Row[]
  later: Row[]
  /** later에서도 밀려 버린 줄 수 */
  dropped: number
}

export const heldOf = (rows: Row[] = []): Held => ({ rows, later: [], dropped: 0 })

/** 새 줄을 받는다. reading은 위를 읽는 중 */
export function receive(held: Held, lines: readonly LogLine[], seen: ((line: LogLine) => boolean) | undefined, reading: boolean, keep = logKeepLines): { held: Held; added: number } {
  const got = append(held.later.length ? held.later : held.rows, lines, seen, Number.MAX_SAFE_INTEGER)
  if (!held.later.length) {
    if (!reading) return { held: heldOf(got.rows.length > keep ? got.rows.slice(-keep) : got.rows), added: got.added }
    if (got.rows.length <= keep) return { held: { ...held, rows: got.rows }, added: got.added }
  }
  const rows = held.later.length ? held.rows : got.rows.slice(0, Math.max(keep, held.rows.length))
  let later = held.later.length ? got.rows : got.rows.slice(rows.length)
  let dropped = held.dropped
  // 표시 한 줄의 자리를 남긴다
  if (later.length > keep - 1) {
    dropped += later.slice(0, later.length - (keep - 1)).reduce((sum, row) => sum + (row.skipped ?? 1), 0)
    later = later.slice(-(keep - 1))
  }
  const next = { rows, later, dropped }
  return { held: reading ? next : release(next, keep), added: got.added }
}

/** 맨 아래로 간다: 최근 것으로 바꾸고, 사이에 버린 것이 있으면 몇 줄인지 둔다 */
export function release(held: Held, keep = logKeepLines): Held {
  if (!held.later.length) return held
  const all = held.dropped > 0 ? [{ text: '', skipped: held.dropped, seq: held.later[0]!.seq - 1 }, ...held.later] : held.rows.concat(held.later)
  return heldOf(all.slice(-keep))
}

export interface Found {
  seq: number
  /** 그 줄에서의 몇 번째 */
  nth: number
}

/** 찾은 글의 자리. 한 줄에서 앞의 것 몇십 개까지 */
function places(low: string, needle: string): number[] {
  const at: number[] = []
  for (let i = low.indexOf(needle); i >= 0 && at.length < logMarksPerLine; i = low.indexOf(needle, i + needle.length)) at.push(i)
  return at
}

/** 대소문자를 가리지 않는다. 겹치지 않게 앞에서부터. 너무 많으면 새 줄의 것부터 남기고 more */
export function find(rows: readonly Row[], query: string, max = logFoundMax): { found: Found[]; more: boolean } {
  const needle = query.toLowerCase()
  const found: Found[] = []
  if (!needle) return { found, more: false }
  // 새 줄부터 거꾸로 모은 뒤 뒤집는다
  for (let i = rows.length - 1; i >= 0 && found.length <= max; i--) {
    const row = rows[i]!
    for (let nth = places(row.text.toLowerCase(), needle).length - 1; nth >= 0; nth--) found.push({ seq: row.seq, nth })
  }
  const more = found.length > max
  if (more) found.length = max
  return { found: found.reverse(), more }
}

export type Tone = 'danger' | 'warning'
export interface Piece {
  text: string
  tone?: Tone
  /** 찾은 것. 그 줄에서의 몇 번째 */
  found?: number
}

const LEVEL = /\b(?:ERROR|FATAL|WARN(?:ING)?)\b/g

/** 한 줄을 색과 찾은 것의 경계로 나눈다 */
export function pieces(text: string, query: string): Piece[] {
  const levels: { from: number; to: number; tone: Tone }[] = []
  for (const m of text.matchAll(LEVEL)) {
    levels.push({ from: m.index, to: m.index + m[0].length, tone: m[0].startsWith('W') ? 'warning' : 'danger' })
    if (levels.length >= logMarksPerLine) break
  }
  const needle = query.toLowerCase()
  const hits: { from: number; to: number }[] = []
  if (needle) {
    const low = text.toLowerCase()
    // 소문자로 바꾸면 길이가 달라지는 글자가 있으면 자리가 어긋나서 강조하지 않는다
    if (low.length === text.length) for (const at of places(low, needle)) hits.push({ from: at, to: at + needle.length })
  }
  if (!levels.length && !hits.length) return [{ text }]
  const cuts = [...new Set([0, text.length, ...levels.flatMap((l) => [l.from, l.to]), ...hits.flatMap((h) => [h.from, h.to])])].sort((a, b) => a - b)
  return cuts.slice(0, -1).map((from, i) => {
    const level = levels.find((l) => from >= l.from && from < l.to)
    const hit = hits.findIndex((h) => from >= h.from && from < h.to)
    return { text: text.slice(from, cuts[i + 1]), ...(level && { tone: level.tone }), ...(hit >= 0 && { found: hit }) }
  })
}

export const skippedText = (count: number): string => `너무 빨라서 ${count.toLocaleString('ko-KR')}줄을 건너뛰었어요`

/** 저장할 글. 시각을 보이고 있으면 docker가 적은 시각을 붙인다 */
export const fileText = (rows: readonly Row[], stamps: boolean): string =>
  rows.map((row) => (row.skipped !== undefined ? skippedText(row.skipped) : stamps && row.at ? `${row.at} ${row.text}` : row.text)).join('\n') + '\n'

// docker logs --timestamps의 글을 줄로 나누고 거른다. 로그의 글은 컨테이너가 정하는 것이라
// 터미널 제어 글자가 화면에 닿지 않게 모두 거른다. 시각이 없는 줄은 docker가 한 말이다
import type { LogLine } from '../models/containers'
import { printable } from './text'

const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)) ?/

/** 색 바꾸기(CSI), 창 제목 같은 것(OSC), 그 밖의 ESC 두 글자 */
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-~])?/g

/** 한 줄(줄바꿈 없음)을 거른다. 진행 막대처럼 \r로 덮어쓴 것은 마지막 것만 */
export function cleanLine(raw: string, max: number): LogLine {
  const stamp = STAMP.exec(raw)
  let text = stamp ? raw.slice(stamp[0].length) : raw
  // /\r+$/는 \r이 길게 이어지면 길이의 제곱이 걸린다
  let end = text.length
  while (end > 0 && text[end - 1] === '\r') end--
  text = text.slice(0, end)
  const back = text.lastIndexOf('\r')
  if (back >= 0) text = text.slice(back + 1)
  let cut = text.length > max * 4
  if (cut) text = text.slice(0, max * 4)
  text = printable(text.replace(ANSI, '').replaceAll('\t', '    '))
  if (text.length > max) {
    cut = true
    // 두 칸짜리 글자의 앞 반만 남기지 않는다
    text = text.slice(0, /[\uD800-\uDBFF]/.test(text[max - 1]!) ? max - 1 : max)
  }
  return { ...(stamp && { at: stamp[1]! }), text, ...(cut && { cut: true as const }) }
}

/**
 * 조각으로 오는 글을 줄로. 끝나지 않은 줄은 들고 있고, 너무 길어지면 그때까지를 잘라 내고 다음 줄바꿈까지 버린다
 */
export function lineSplitter(max: number) {
  let held = ''
  let skipping = false
  const limit = max * 4 + 64
  return {
    push(piece: string): string[] {
      const parts = piece.split('\n')
      const lines: string[] = []
      for (let i = 0; i < parts.length; i++) {
        const ended = i < parts.length - 1
        if (!skipping) {
          held += parts[i]
          if (held.length > limit) {
            lines.push(held.slice(0, limit))
            held = ''
            skipping = true
          } else if (ended) {
            lines.push(held)
            held = ''
          }
        }
        if (ended) skipping = false
      }
      return lines
    },
    /** 끝에 줄바꿈 없이 남은 것 */
    rest(): string | undefined {
      const last = held
      held = ''
      return last || undefined
    }
  }
}

/** 견줄 수 있는 때: 초와 나노초 */
function stampOf(at: string): [number, number] {
  const fraction = /\.(\d+)/.exec(at)?.[1] ?? ''
  return [Date.parse(at.replace(/\.\d+/, '')), Number(fraction.padEnd(9, '0'))]
}

export function compareStamps(a: string, b: string): number {
  const [x, y] = [stampOf(a), stampOf(b)]
  return x[0] - y[0] || x[1] - y[1]
}

/**
 * --since로 이을 때 겹치는 것을 한 번만. since는 같은 때도 주므로 마지막 때의 줄은 가진 만큼 뺀다.
 * 돌려준 함수에 새로 온 줄을 차례로 주면, 이미 가진 것이면 true
 */
export function overlapOf(held: readonly LogLine[]): (line: LogLine) => boolean {
  let last: string | undefined
  for (let i = held.length - 1; i >= 0 && last === undefined; i--) last = held[i]!.at
  if (last === undefined) return () => false
  const left = new Map<string, number>()
  for (const line of held) if (line.at === last) left.set(line.text, (left.get(line.text) ?? 0) + 1)
  let past = false
  return (line) => {
    if (past || line.at === undefined) return false
    const order = compareStamps(line.at, last)
    if (order < 0) return true
    if (order > 0) {
      past = true
      return false
    }
    const count = left.get(line.text)
    if (!count) return false
    left.set(line.text, count - 1)
    return true
  }
}

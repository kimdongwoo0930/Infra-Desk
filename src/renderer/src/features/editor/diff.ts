// 연 때의 내용과 지금 서버의 내용에서 바뀐 곳. 확인 창에 앞의 몇 줄만 보인다

export interface DiffLine {
  kind: 'same' | 'removed' | 'added'
  text: string
}

export interface Diff {
  /** 처음 바뀐 곳 둘레 */
  lines: DiffLine[]
  /** 보이는 첫 줄과 끝 줄의 번호. 지금 서버의 내용에서 */
  from: number
  to: number
  /** 다 보이지 못한 바뀐 줄의 수 */
  more: number
}

export interface DiffLimits {
  lines: number
  chars: number
  /** 이보다 많이 다르면 줄을 맞추지 않고 통째로 바뀐 것으로 친다. 화면이 멈추지 않게 */
  edits: number
}

/** Myers의 O(ND). edits를 넘으면 null */
function match(a: string[], b: string[], edits: number): DiffLine[] | null {
  const max = Math.min(a.length + b.length, edits)
  const v = new Int32Array(2 * max + 2)
  const trace: Int32Array[] = []
  const at = (k: number): number => k + max
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(at(-d), at(d) + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at(k - 1)]! < v[at(k + 1)]!) ? v[at(k + 1)]! : v[at(k - 1)]! + 1
      let y = x - k
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x++
        y++
      }
      v[at(k)] = x
      if (x >= a.length && y >= b.length) return walk(a, b, trace, d)
    }
  }
  return null
}

/** 끝에서 거꾸로 온 길을 짚는다. trace[d]는 d번째를 시작할 때의 -d..d */
function walk(a: string[], b: string[], trace: Int32Array[], last: number): DiffLine[] {
  const out: DiffLine[] = []
  let x = a.length
  let y = b.length
  for (let d = last; d > 0; d--) {
    const before = trace[d]!
    const get = (k: number): number => before[k + d]!
    const k = x - y
    const down = k === -d || (k !== d && get(k - 1) < get(k + 1))
    const px = get(down ? k + 1 : k - 1)
    const py = px - (down ? k + 1 : k - 1)
    while (x > px + (down ? 0 : 1) && y > py + (down ? 1 : 0)) {
      out.push({ kind: 'same', text: a[--x]! })
      y--
    }
    out.push(down ? { kind: 'added', text: b[--y]! } : { kind: 'removed', text: a[--x]! })
  }
  while (x > 0 && y > 0) {
    out.push({ kind: 'same', text: a[--x]! })
    y--
  }
  return out.reverse()
}

/** 줄바꿈만 다르면 null */
export function diffLines(before: string, after: string, limits: DiffLimits): Diff | null {
  const a = before.split(/\r\n|\r|\n/)
  const b = after.split(/\r\n|\r|\n/)
  // 둘 다 줄바꿈으로 끝나면 그 뒤의 빈 줄은 줄이 아니다
  if (a.length > 1 && b.length > 1 && a.at(-1) === '' && b.at(-1) === '') {
    a.pop()
    b.pop()
  }
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  if (head === a.length && head === b.length) return null
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const left = a.slice(head, a.length - tail)
  const right = b.slice(head, b.length - tail)
  const middle = match(left, right, limits.edits) ?? [
    ...left.map((text): DiffLine => ({ kind: 'removed', text })),
    ...right.map((text): DiffLine => ({ kind: 'added', text }))
  ]
  const context = (text: string | undefined): DiffLine[] => (text === undefined ? [] : [{ kind: 'same', text }])
  const all = [...context(head > 0 ? a[head - 1] : undefined), ...middle, ...context(tail > 0 ? a[a.length - tail] : undefined)]
  const lines = all.slice(0, limits.lines).map((line) => ({ ...line, text: line.text.length > limits.chars ? `${line.text.slice(0, limits.chars)}…` : line.text }))
  const from = Math.max(1, head)
  const shown = lines.filter((line) => line.kind !== 'removed').length
  return {
    lines,
    from,
    to: from + Math.max(0, shown - 1),
    more: all.slice(limits.lines).filter((line) => line.kind !== 'same').length
  }
}

import { cx } from './cx'

const WIDTH = 200
const HEIGHT = 40

export interface SparkPoint {
  at: number
  value: number
  /** 이 점을 남길 때의 읽는 간격(ms) */
  interval: number
}

/** 두 점 사이가 읽는 간격의 1.5배보다 벌어진 빈 구간인지. 간격을 바꾼 앞뒤는 더 긴 쪽으로 본다 */
export const broken = (a: Omit<SparkPoint, 'value'>, b: Omit<SparkPoint, 'value'>): boolean =>
  b.at - a.at > Math.max(a.interval, b.interval) * 1.5

/** x는 시각이다. 점 사이가 읽는 간격의 1.5배보다 벌어지면 선을 끊는다. 왼쪽으로 넘친 선은 잘린다 */
export function Sparkline({
  points,
  from,
  to,
  label,
  max = 100,
  stale
}: {
  points: SparkPoint[]
  from: number
  to: number
  label: string
  max?: number
  stale?: boolean
}) {
  const runs: [x: number, y: number][][] = []
  // 창 앞의 점 하나까지 써서 왼쪽 끝부터 잇는다
  const first = points.findIndex((p) => p.at >= from)
  let last: SparkPoint | undefined
  for (const point of first < 0 ? [] : points.slice(Math.max(0, first - 1))) {
    const { at, value } = point
    if (at > to) continue
    if (!last || broken(last, point)) runs.push([])
    last = point
    const y = HEIGHT - (Math.min(max, Math.max(0, value)) / (max || 1)) * (HEIGHT - 2) - 1
    runs.at(-1)!.push([((at - from) / (to - from)) * WIDTH, y])
  }

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      className={cx('block h-9 w-full', stale ? 'text-ink-muted' : 'text-chart-1')}
    >
      {runs.map((run, index) => {
        // 점이 하나뿐인 구간도 보이게 짧은 선으로
        const shown = run.length === 1 ? [run[0]!, [run[0]![0] + 2, run[0]![1]] as const] : run
        const line = shown.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
        return (
          <g key={index}>
            <path d={`${line} V${HEIGHT} H${shown[0]![0]} Z`} fill="currentColor" opacity="0.15" />
            <path d={line} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
        )
      })}
    </svg>
  )
}

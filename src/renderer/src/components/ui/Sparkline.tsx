import { cx } from './cx'

const WIDTH = 200
const HEIGHT = 40

export interface SparkPoint {
  at: number
  value: number
}

/** x는 시각이다. 점 사이가 gap보다 벌어지면 선을 끊는다 */
export function Sparkline({
  points,
  from,
  to,
  gap,
  label,
  max = 100,
  stale
}: {
  points: SparkPoint[]
  from: number
  to: number
  gap: number
  label: string
  max?: number
  stale?: boolean
}) {
  const runs: [x: number, y: number][][] = []
  let last = -Infinity
  for (const { at, value } of points) {
    if (at < from || at > to) continue
    if (at - last > gap) runs.push([])
    last = at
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

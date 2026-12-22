import { cx } from './cx'

const WIDTH = 200
const HEIGHT = 40

/** 값이 null인 곳에서 선을 끊는다 */
export function Sparkline({
  values,
  label,
  max = 100,
  stale
}: {
  values: (number | null)[]
  label: string
  max?: number
  stale?: boolean
}) {
  const step = values.length > 1 ? WIDTH / (values.length - 1) : 0
  const runs: [x: number, y: number][][] = [[]]
  values.forEach((value, index) => {
    if (value === null) return void runs.push([])
    const y = HEIGHT - (Math.min(max, Math.max(0, value)) / (max || 1)) * (HEIGHT - 2) - 1
    runs.at(-1)!.push([index * step, y])
  })

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      className={cx('block h-9 w-full', stale ? 'text-ink-muted' : 'text-chart-1')}
    >
      {runs
        .filter((run) => run.length > 0)
        .map((run) => {
          // 점이 하나뿐인 구간도 보이게 짧은 선으로
          const points = run.length === 1 ? [run[0]!, [run[0]![0] + 2, run[0]![1]] as const] : run
          const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
          return (
            <g key={line}>
              <path d={`${line} V${HEIGHT} H${points[0]![0]} Z`} fill="currentColor" opacity="0.15" />
              <path d={line} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </g>
          )
        })}
    </svg>
  )
}

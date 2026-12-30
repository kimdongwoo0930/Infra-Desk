// 시간 그래프 하나(SVG). 빈 구간의 바탕, 선과 면, 눈금, 그리고 모든 그래프가 함께 쓰는 세로줄과 그 시각의 값.
// 계산은 lib/chart.ts. 화면 낭독기에는 미는 막대(slider)로: 이름이 요약이고 값이 옮긴 자리의 글이다
import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import type { HistoryBucket, HistoryMetric, HistoryRange } from '../../../../shared/models/overview'
import { cx } from '../../components/ui/cx'
import { chartHeight, tickGap } from '../../config/graph'
import { blanks, bucketTime, GAP_LABEL, moved, nearest, runs, timeOf, timeTicks, type Axis, type Point } from '../../lib/chart'

export interface Series {
  metric: HistoryMetric
  label: string
  /** 두 번째 선은 보라 */
  second?: boolean
  /** 선 아래를 흐리게 */
  area?: boolean
}

export interface ChartProps {
  /** 그래프의 이름과 지금까지의 요약. 화면 낭독기가 읽는다 */
  summary: string
  axis: Axis
  range: HistoryRange
  buckets: HistoryBucket[]
  series: readonly Series[]
  /** 세로축의 끝과 눈금의 글 */
  max: number
  tick: (value: number) => string
  format: (value: number) => string
  /** 긴 기간에서 평균 선 아래의 흐린 면을 최고까지 */
  peaks?: boolean
  /** 모든 그래프가 같이 쓰는 커서의 시각 */
  cursor: number | undefined
  onCursor: (at: number | undefined) => void
  /** 기록이 하나도 없다 */
  empty?: string
}

/** 세로축 글의 자리. 글이 길면("6 MB/s") 넓힌다 */
const LEFT_MIN = 40
const CHAR = 6.5
const RIGHT = 6
const TOP = 6
const BOTTOM = 18
const PLOT = chartHeight - TOP - BOTTOM

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current!
    setWidth(node.clientWidth)
    const watch = new ResizeObserver(() => setWidth(node.clientWidth))
    watch.observe(node)
    return () => watch.disconnect()
  }, [])
  return [ref, width]
}

/** 칸의 값을 글로. 값이 없으면 까닭 */
function describe(bucket: HistoryBucket, series: readonly Series[], format: (value: number) => string, peaks: boolean): { rows: [string, string, boolean][]; note?: string } {
  const rows = series.flatMap(({ metric, label, second }): [string, string, boolean][] => {
    const value = bucket.values?.[metric]
    if (!value) return []
    const own: [string, string, boolean][] = [[peaks ? '평균' : label, format(value[0]), Boolean(second)]]
    if (peaks) own.push(['최고', format(value[1]), Boolean(second)])
    return own
  })
  return rows.length ? { rows } : { rows, note: bucket.gap ? GAP_LABEL[bucket.gap] : '기록 없음' }
}

export const TimeChart = memo(function TimeChart({ summary, axis, range, buckets, series, max, tick, format, peaks = false, cursor, onCursor, empty }: ChartProps) {
  const [ref, width] = useWidth()
  const hatch = useId()
  const LEFT = Math.max(LEFT_MIN, Math.ceil(tick(max).length * CHAR) + 10)
  const plot = Math.max(1, width - LEFT - RIGHT)
  const span = Math.max(1, axis.to - axis.from)
  const x = (at: number): number => LEFT + (Math.min(axis.to, Math.max(axis.from, at)) - axis.from) * (plot / span)
  const y = (value: number): number => TOP + PLOT - (Math.min(max, Math.max(0, value)) / max) * PLOT
  const base = TOP + PLOT

  // 글이 겹치는 눈금은 건너뛴다(좁은 창, 왼쪽 끝에 붙은 것)
  let taken = -Infinity
  const ticks = timeTicks(axis.from, axis.to, range).flatMap(({ at: time, label }) => {
    const px = x(time)
    // 양 끝의 글이 잘리지 않게
    const anchor: 'start' | 'middle' | 'end' = px < LEFT + 20 ? 'start' : px > LEFT + plot - 20 ? 'end' : 'middle'
    const wide = label.length * CHAR
    const start = anchor === 'start' ? px : anchor === 'end' ? px - wide : px - wide / 2
    if (start < taken + tickGap) return []
    taken = start + wide
    return [{ time, label, px, anchor }]
  })
  const highest = peaks && axis.stepMs > 0

  const path = (run: Point[], pick: (p: Point) => number): string => {
    const points = run.map((p) => [x(p.at), y(pick(p))] as const)
    // 점이 하나뿐인 구간도 보이게 짧은 선으로
    const shown = points.length === 1 ? [points[0]!, [points[0]![0] + 2, points[0]![1]] as const] : points
    return shown.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ')
  }
  const closed = (run: Point[], pick: (p: Point) => number): string => `${path(run, pick)} V${base} H${x(run[0]!.at).toFixed(1)} Z`

  const index = cursor === undefined ? undefined : nearest(buckets, cursor, axis)
  const bucket = index === undefined ? undefined : buckets[index]
  const at = bucket && x(timeOf(bucket, axis))
  const said = bucket && describe(bucket, series, format, highest)
  const valueText = bucket && said ? [bucketTime(bucket.at, axis.stepMs), said.note ?? said.rows.map(([label, value]) => `${label} ${value}`).join(', ')].join(', ') : '자리를 고르지 않았어요'

  const go = (by: number): void => {
    const next = moved(index, by, buckets.length)
    if (next !== undefined) onCursor(timeOf(buckets[next]!, axis))
  }

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={summary}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, buckets.length - 1)}
      aria-valuenow={index ?? Math.max(0, buckets.length - 1)}
      aria-valuetext={valueText}
      className="relative w-full rounded-sm"
      style={{ height: chartHeight }}
      onMouseMove={(event) => {
        const px = event.clientX - event.currentTarget.getBoundingClientRect().left
        const found = nearest(buckets, axis.from + ((px - LEFT) / plot) * span, axis)
        if (found !== undefined) onCursor(timeOf(buckets[found]!, axis))
      }}
      onMouseLeave={() => onCursor(undefined)}
      onBlur={() => onCursor(undefined)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') go(-1)
        else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') go(1)
        else if (event.key === 'Home') go(-buckets.length)
        else if (event.key === 'End') go(buckets.length)
        else if (event.key === 'Escape' && cursor !== undefined) onCursor(undefined)
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {width > 0 && (
        <svg aria-hidden="true" width={width} height={chartHeight} className="block text-small">
          <defs>
            <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" className="stroke-line-control" strokeWidth="1" />
            </pattern>
          </defs>
          {blanks(buckets, axis).map((blank) => {
            const left = x(blank.from)
            const wide = x(blank.to) - left
            const label = GAP_LABEL[blank.gap]
            return (
              <g key={blank.from}>
                <rect x={left} y={TOP} width={wide} height={PLOT} className="fill-surface-selected" opacity="0.6" />
                {blank.gap !== 'off' && <rect x={left} y={TOP} width={wide} height={PLOT} fill={`url(#${hatch})`} />}
                {/* 좁으면 글 없이. 말풍선에는 나온다 */}
                {wide >= label.length * 11 + 8 && (
                  <text x={left + 4} y={TOP + 13} className="fill-ink-muted">
                    {label}
                  </text>
                )}
              </g>
            )
          })}
          {[max, max / 2, 0].map((value) => (
            <g key={value}>
              <line x1={LEFT} x2={LEFT + plot} y1={y(value)} y2={y(value)} className="stroke-line" />
              <text x={LEFT - 6} y={y(value) + 4} textAnchor="end" className="fill-ink-muted tabular-nums">
                {tick(value)}
              </text>
            </g>
          ))}
          {ticks.map(({ time, label, px, anchor }) => (
            <text key={time} x={px} y={chartHeight - 4} textAnchor={anchor} className="fill-ink-muted tabular-nums">
              {label}
            </text>
          ))}
          {series.map(({ metric, second, area }) => (
            <g key={metric} className={second ? 'text-chart-2' : 'text-chart-1'}>
              {runs(buckets, metric, axis).map((run) => (
                <g key={run[0]!.at}>
                  {area && <path d={closed(run, (p) => (highest ? p.top : p.avg))} fill="currentColor" opacity="0.15" />}
                  <path d={path(run, (p) => p.avg)} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                </g>
              ))}
            </g>
          ))}
          {bucket && at !== undefined && (
            <g>
              <line x1={at} x2={at} y1={TOP} y2={base} className="stroke-ink-muted" />
              {series.map(({ metric, second }) => {
                const value = bucket.values?.[metric]
                return value && <circle key={metric} cx={at} cy={y(value[0])} r="3.5" className={second ? 'fill-chart-2' : 'fill-chart-1'} />
              })}
            </g>
          )}
        </svg>
      )}
      {empty && (
        <p className="absolute inset-0 flex items-center justify-center text-body text-ink-muted" style={{ paddingBottom: BOTTOM }}>
          {empty}
        </p>
      )}
      {bucket && said && at !== undefined && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1 z-10 w-max rounded-md border border-line-pop bg-surface px-2.5 py-1.5 text-small shadow-pop"
          // 오른쪽 반에서는 줄의 왼쪽에
          style={at > width / 2 ? { right: width - at + 8 } : { left: at + 8 }}
        >
          <p className="text-ink-muted tabular-nums">{bucketTime(bucket.at, axis.stepMs)}</p>
          {said.note ? (
            <p>{said.note}</p>
          ) : (
            said.rows.map(([label, value, second]) => (
              <p key={label} className="flex items-center gap-1.5">
                <span className={cx('size-2 flex-none rounded-xs', second ? 'bg-chart-2' : 'bg-chart-1')} />
                {label}
                <b className="ml-auto pl-3 tabular-nums">{value}</b>
              </p>
            ))
          )}
        </div>
      )}
    </div>
  )
})

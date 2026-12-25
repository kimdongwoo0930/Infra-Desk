// 테마 카드 안의 작은 화면. data-theme으로 지금 테마와 상관없이 자기 테마의 토큰을 쓴다
import type { ThemeName } from '../../../../shared/bridge/bridge'
import { cx } from '../../components/ui/cx'

const ROWS = [
  { width: 'w-3/5' },
  { width: 'w-3/4', selected: true },
  { width: 'w-1/2' },
  { width: 'w-2/3', off: true }
]

export function ThemePreview({ theme }: { theme: ThemeName }) {
  return (
    <span data-theme={theme} aria-hidden="true" className="flex h-42 flex-col overflow-hidden rounded-md border border-line bg-bg">
      <span className="flex h-4.5 flex-none items-center gap-1 border-b border-line bg-surface px-2">
        <span className="size-1.5 rounded-full bg-accent" />
        <span className="h-1 w-9 rounded-full bg-ink" />
      </span>
      <span className="flex min-h-0 flex-1">
        <span className="flex w-1/3 flex-col gap-0.5 border-r border-line bg-surface px-1.5 py-2">
          {ROWS.map((row, i) => (
            <span key={i} className={cx('flex items-center gap-1.5 rounded-sm px-1.5 py-1', row.selected && 'bg-surface-selected')}>
              <span className={cx('size-1.5 flex-none rounded-full', row.off ? 'bg-line-control' : 'bg-accent')} />
              <span className={cx('h-1.5 rounded-full bg-line-control', row.width)} />
            </span>
          ))}
        </span>
        <span className="flex flex-1 flex-col gap-2 p-2.5">
          <span className="h-2 w-2/5 rounded-full bg-ink" />
          <span className="flex gap-1.5">
            {[0, 1, 2].map((i) => (
              <span key={i} className="flex flex-1 flex-col gap-1.5 rounded-sm border border-line bg-surface p-2">
                <span className="h-1 w-2/5 rounded-full bg-line-control" />
                <span className="h-2 w-3/5 rounded-full bg-ink" />
                <span className="h-1 rounded-full bg-line" />
              </span>
            ))}
          </span>
          <span className="flex-1 rounded-sm border border-line bg-surface" />
        </span>
      </span>
    </span>
  )
}

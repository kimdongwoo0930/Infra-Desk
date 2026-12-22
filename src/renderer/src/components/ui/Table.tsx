import type { ReactNode } from 'react'
import { cx } from './cx'

export interface TableProps {
  /** 표의 이름 (화면 읽기 프로그램용) */
  label: string
  /** 카드 안에 넣을 때. 테두리와 머리 바탕이 없다 */
  plain?: boolean
  columns: { header: ReactNode; className?: string }[]
  rows: { id: string; cells: ReactNode[]; disabled?: boolean }[]
}

export function Table({ label, plain, columns, rows }: TableProps) {
  return (
    <div className={cx('overflow-x-auto', !plain && 'rounded-lg border border-line bg-surface')}>
      <table aria-label={label} className="w-full border-collapse text-left text-body">
        <thead>
          <tr className={cx(!plain && 'bg-surface-sunken')}>
            {columns.map((column, i) => (
              <th key={i} scope="col" className={cx('px-3 py-2 text-label whitespace-nowrap text-ink-muted', plain && 'first:pl-4.5 last:pr-4.5', column.className)}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              aria-disabled={row.disabled || undefined}
              className={cx('border-t border-line', row.disabled && 'text-ink-muted')}
            >
              {row.cells.map((cell, i) => (
                <td key={i} className={cx('h-11 px-3 py-2 align-middle', plain && 'first:pl-4.5 last:pr-4.5', columns[i]?.className)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
